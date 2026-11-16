import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execute, PostgreSQLUnavailable } from "./sql-harness.mjs";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));

function processDouble(capture = true) {
  const child = new EventEmitter();
  child.stdout = capture ? new EventEmitter() : null;
  child.stderr = capture ? new EventEmitter() : null;
  child.kill = vi.fn();
  return child;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("PostgreSQL utility output ownership", () => {
  it("starts a background server without pipes that its descendants could retain", async () => {
    spawn.mockImplementation((_binary, _args, options) => {
      const ignored = options.stdio === "ignore";
      const child = processDouble(!ignored);
      queueMicrotask(() => {
        child.emit("exit", 0);
        // A live descendant keeps captured pipes open even after the launcher exits.
        if (ignored) child.emit("close", 0);
      });
      return child;
    });
    await expect(execute("pg_ctl", ["start"], { captureOutput: false })).resolves.toBe("");
    expect(spawn).toHaveBeenCalledWith(
      "pg_ctl",
      ["start"],
      expect.objectContaining({
        stdio: "ignore",
        shell: false,
        windowsHide: true,
      }),
    );
  });

  it("still collects version and cluster-identity output until streams close", async () => {
    const child = processDouble();
    spawn.mockReturnValue(child);
    const result = execute("pg_controldata", ["synthetic-data"]);
    child.emit("exit", 0);
    child.stdout.emit("data", "Database system identifier: 123456\n");
    child.emit("close", 0);
    await expect(result).resolves.toBe("Database system identifier: 123456\n");
  });

  it("rejects a failed startup with output capture disabled", async () => {
    const child = processDouble(false);
    spawn.mockReturnValue(child);
    const result = execute("pg_ctl", ["start"], { captureOutput: false });
    child.emit("close", 1);
    await expect(result).rejects.toThrow("Local PostgreSQL process failed");
  });

  it("keeps missing binaries distinct from a successful utility exit", async () => {
    const child = processDouble(false);
    spawn.mockReturnValue(child);
    const result = execute("pg_ctl", ["start"], { captureOutput: false });
    child.emit("error", Object.assign(new Error("unavailable"), { code: "ENOENT" }));
    await expect(result).rejects.toBeInstanceOf(PostgreSQLUnavailable);
  });
});
