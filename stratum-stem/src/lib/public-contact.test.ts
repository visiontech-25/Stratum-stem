import { describe, expect, it } from "vitest";
import {
  getPublicContact,
  normalizeEmail,
  normalizePhone,
  normalizeWhatsAppUrl,
} from "./public-contact";

describe("normalizeWhatsAppUrl", () => {
  it("accepts group invites, wa.me chats and send links", () => {
    expect(normalizeWhatsAppUrl("https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv")).toBe(
      "https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv",
    );
    expect(normalizeWhatsAppUrl("https://wa.me/254700000000")).toBe("https://wa.me/254700000000");
    expect(
      normalizeWhatsAppUrl("https://api.whatsapp.com/send/?phone=254700000000&text=Hi"),
    ).toContain("phone=254700000000");
  });
  it("rejects everything else", () => {
    for (const bad of [
      undefined,
      "",
      "http://chat.whatsapp.com/AbCdEfGhIjKlMnOp",
      "https://evil.example/chat.whatsapp.com/AbCdEfGhIjKl",
      "https://user:pw@chat.whatsapp.com/AbCdEfGhIjKlMnOp",
      "https://chat.whatsapp.com/short",
      "javascript:alert(1)",
      "https://wa.me/abc",
      "https://chat.whatsapp.com:8443/AbCdEfGhIjKlMnOp",
      `https://chat.whatsapp.com/${"a".repeat(400)}`,
    ]) {
      expect(normalizeWhatsAppUrl(bad)).toBeNull();
    }
  });
});

describe("getPublicContact", () => {
  it("publishes nothing by default", () => {
    expect(getPublicContact({})).toEqual({
      whatsappUrl: null,
      whatsappEnabled: true,
      email: null,
      phone: null,
      location: null,
    });
  });
  it("drops invalid values and honours the enabled switch", () => {
    const contact = getPublicContact({
      PUBLIC_WHATSAPP_URL: "nope",
      PUBLIC_WHATSAPP_ENABLED: "false",
      PUBLIC_CONTACT_EMAIL: "bad",
      PUBLIC_CONTACT_PHONE: "abc",
    });
    expect(contact).toMatchObject({
      whatsappUrl: null,
      whatsappEnabled: false,
      email: null,
      phone: null,
    });
  });
  it("keeps valid email and phone", () => {
    expect(normalizeEmail("hello@example.org")).toBe("hello@example.org");
    expect(normalizePhone("+254 700 000 000")).toBe("+254 700 000 000");
  });
});
