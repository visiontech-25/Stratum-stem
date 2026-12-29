<#
.SYNOPSIS
Opens an interactive private Supabase Auth setup using the installed application SDK.
.DESCRIPTION
Run without parameters in a private PowerShell console. Prompts for the project
publishable key, existing application email/password and current TOTP code.
Secret input is hidden and passed through a child process's stdin, never arguments,
environment files or transcripts. Displays a manual enrollment key only locally
when the user explicitly chooses ENROLL. No replacement identity, owner role or
legal acceptance is created. The in-memory session is revoked locally on exit;
other sessions and existing factors remain. Reports failures without provider data.
When Supabase requires Turnstile, opens a temporary loopback browser check using
the widget's public site key. No account credentials enter that page.
.EXAMPLE
& '.\tools\setup-owner-auth.ps1'
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$process = $null
$processStarted = $false
$exitCode = 1
try {
    $Host.UI.RawUI.WindowTitle = 'Stratum - private owner setup'
    Write-Host 'Keep this window private. Enter credentials here, never in chat.'
    Write-Host 'Your Supabase dashboard authenticator is separate. Keep this window private.'
    Write-Host 'Close the window to cancel.'
    $workerPath = Join-Path $PSScriptRoot 'setup-owner-auth.mjs'
    if (-not (Test-Path -LiteralPath $workerPath -PathType Leaf)) { throw 'Missing Auth setup worker.' }
    $nodePath = (Get-Command node -CommandType Application -ErrorAction Stop).Source
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $nodePath
    $startInfo.Arguments = '"' + $workerPath + '" --private-console'
    $startInfo.WorkingDirectory = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardInput = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    if (-not $process.Start()) { throw 'Auth setup process did not start.' }
    $processStarted = $true
    $discardedErrors = $process.StandardError.ReadToEndAsync()
    while (-not $process.StandardOutput.EndOfStream) {
        $line = $process.StandardOutput.ReadLine()
        $event = $line | ConvertFrom-Json
        switch ($event.kind) {
            'ask' {
                if ($event.hidden) {
                    $secureValue = Read-Host -Prompt $event.label -AsSecureString
                    $pointer = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureValue)
                    try { $value = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
                    finally {
                        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
                        $secureValue.Dispose()
                    }
                } else { $value = Read-Host -Prompt $event.label }
                $process.StandardInput.WriteLine((@{ value = $value } | ConvertTo-Json -Compress))
                $process.StandardInput.Flush()
                $value = $null
            }
            'notice' { Write-Host $event.message }
            'browser' {
                if ($event.url -notmatch '^http://127\.0\.0\.1:([0-9]{1,5})/[a-f0-9]{64}$') { throw 'Invalid local verification URL.' }
                $stratumBrowserUri = [System.Uri]$event.url
                if ($stratumBrowserUri.Port -lt 1 -or $stratumBrowserUri.Port -gt 65535) { throw 'Invalid local verification port.' }
                Write-Host 'Complete the security check in the browser, then return to this window.'
                Start-Process -FilePath $event.url | Out-Null
            }
            'enrollment' {
                if ($event.secret -notmatch '^[A-Z2-7]{16,128}$') { throw 'Invalid manual enrollment key.' }
                Write-Host 'In your authenticator choose Add account / Enter a setup key.'
                Write-Host 'Name: Stratum; type: time-based (TOTP). Enter this private key:'
                Write-Host $event.secret -ForegroundColor Yellow
                $event.secret = $null
            }
            'done' { }
            default { throw 'Unexpected Auth setup output.' }
        }
        $line = $null
        $event = $null
    }
    $process.WaitForExit()
    $exitCode = $process.ExitCode
} catch {
    Write-Host 'Private setup stopped. Check the displayed step; no provider details are printed.'
} finally {
    if ($null -ne $process) {
        if ($processStarted -and -not $process.HasExited) {
            $process.StandardInput.Close()
            if (-not $process.WaitForExit(25000)) { $process.Kill() }
        }
        $process.Dispose()
    }
    Write-Host 'This setup window is finished. No credentials were saved to local files.'
    Read-Host -Prompt 'Press Enter to close' | Out-Null
}
exit $exitCode
