import { runtimeEnvironment } from "@/lib/runtime-environment";
/**
 * Legacy server-environment normalization used only for independent inquiry-configuration identity matching.
 * It is not a public contact publication source: pages and the widget use public-contact-settings-reader.
 * Configuring this address does not publish it, redirect inquiry replies or establish organizational approval.
 * Existing values are preserved; invalid values remain null. No provider calls occur here.
 */
export type PublicContact = {
  whatsappUrl: string | null;
  whatsappEnabled: boolean;
  email: string | null;
  phone: string | null;
  location: string | null;
};

const MAX_URL_LENGTH = 300;

/** Accepts only https WhatsApp group invites, wa.me chats and api.whatsapp.com/send links. */
export function normalizeWhatsAppUrl(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value || value.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (host === "chat.whatsapp.com")
    return /^\/[A-Za-z0-9]{10,40}\/?$/.test(url.pathname) ? url.toString() : null;
  if (host === "wa.me") return /^\/\d{7,15}\/?$/.test(url.pathname) ? url.toString() : null;
  if (host === "api.whatsapp.com")
    return /^\/send\/?$/.test(url.pathname) &&
      /^\d{7,15}$/.test(url.searchParams.get("phone") ?? "")
      ? url.toString()
      : null;
  return null;
}

function cleanText(raw: string | undefined, max: number): string | null {
  const value = raw?.replace(/\s+/g, " ").trim();
  return value && value.length <= max ? value : null;
}

export function normalizeEmail(raw: string | undefined): string | null {
  const value = cleanText(raw, 120);
  return value && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(value) ? value : null;
}

export function normalizePhone(raw: string | undefined): string | null {
  const value = cleanText(raw, 24);
  return value && /^\+?[0-9][0-9 ()-]{6,22}$/.test(value) ? value : null;
}

/** Legacy environment-only organization-identity configuration; not used for public presentation.
 * @param env Server environment; values are normalized, not published, verified or sent to a provider.
 * @returns Null for absent/invalid fields. Inquiry configuration uses only its independent email match.
 */
export function getPublicContact(
  env: Record<string, string | undefined> = runtimeEnvironment(),
): PublicContact {
  return {
    whatsappUrl: normalizeWhatsAppUrl(env.PUBLIC_WHATSAPP_URL),
    whatsappEnabled: env.PUBLIC_WHATSAPP_ENABLED?.trim().toLowerCase() !== "false",
    email: normalizeEmail(env.PUBLIC_CONTACT_EMAIL),
    phone: normalizePhone(env.PUBLIC_CONTACT_PHONE),
    location: cleanText(env.PUBLIC_CONTACT_LOCATION, 160),
  };
}
