import { describe, expect, it } from "vitest";
import {
  sharedDatabaseEndpointValid,
  sharedSupabaseDatabaseEnvironment,
} from "./supabase-database-configuration";

const endpoint = "postgresql://database.example.invalid:5432/synthetic_database";
const ca = "-----BEGIN CERTIFICATE-----\nSYNTHETIC-NOT-A-CERTIFICATE";
const shared = { SUPABASE_DATABASE_URL: endpoint, SUPABASE_DATABASE_CA_PEM: ca };

describe("shared Supabase database defaults", () => {
  it("shares the endpoint and CA while preserving distinct capability credentials and the source", () => {
    const source = {
      ...shared,
      STAFF_DATABASE_USER: "synthetic_staff_login",
      STAFF_DATABASE_PASSWORD: "synthetic-staff-password",
      CUSTOMER_DATABASE_USER: "synthetic_customer_login",
      CUSTOMER_DATABASE_PASSWORD: "synthetic-customer-password",
      STAFF_AUTH_SCHEMA_REVIEWED: "false",
    };
    const original = { ...source };
    const resolved = sharedSupabaseDatabaseEnvironment(source) as Record<string, string>;
    for (const prefix of ["STAFF", "CUSTOMER"]) {
      const url = new URL(resolved[`${prefix}_DATABASE_URL`]);
      expect(url.hostname).toBe("database.example.invalid");
      expect(url.port).toBe("5432");
      expect(url.pathname).toBe("/synthetic_database");
      expect(decodeURIComponent(url.username)).toBe(
        source[`${prefix}_DATABASE_USER` as keyof typeof source],
      );
      expect(decodeURIComponent(url.password)).toBe(
        source[`${prefix}_DATABASE_PASSWORD` as keyof typeof source],
      );
      expect(resolved[`${prefix}_DATABASE_CA_PEM`]).toBe(ca);
    }
    expect(resolved).not.toHaveProperty("STAFF_DATABASE_PASSWORD");
    expect(resolved).not.toHaveProperty("BILLING_DATABASE_URL");
    expect(resolved).not.toHaveProperty("BILLING_DATABASE_CA_PEM");
    expect(resolved.STAFF_AUTH_SCHEMA_REVIEWED).toBe("false");
    expect(source).toEqual(original);
    expect(sharedSupabaseDatabaseEnvironment(resolved)).toEqual(resolved);
  });

  it("URI-encodes raw credentials once, including percent signs and reserved characters", () => {
    const user = "synthetic_login.project-ref";
    const password = "synthetic:@/%?# $\\password";
    const resolved = sharedSupabaseDatabaseEnvironment({
      ...shared,
      STAFF_DATABASE_USER: user,
      STAFF_DATABASE_PASSWORD: password,
    }) as Record<string, string>;
    const url = new URL(resolved.STAFF_DATABASE_URL);
    expect(decodeURIComponent(url.username)).toBe(user);
    expect(decodeURIComponent(url.password)).toBe(password);
    expect(url.search).toBe("");
    expect(url.hash).toBe("");
  });

  it("preserves a dedicated database and certificate override without copying its credentials", () => {
    const override = "postgresql://synthetic:synthetic-password@other.example.invalid/other";
    const resolved = sharedSupabaseDatabaseEnvironment({
      ...shared,
      STAFF_DATABASE_URL: override,
      STAFF_DATABASE_CA_PEM: "dedicated-synthetic-ca",
      CUSTOMER_DATABASE_URL:
        "postgresql://synthetic:synthetic-password@database.example.invalid/customer",
    });
    expect(resolved.STAFF_DATABASE_URL).toBe(override);
    expect(resolved.STAFF_DATABASE_CA_PEM).toBe("dedicated-synthetic-ca");
    expect(resolved.CUSTOMER_DATABASE_CA_PEM).toBe(ca);
  });

  it.each([
    { STAFF_DATABASE_USER: "synthetic_login" },
    { STAFF_DATABASE_PASSWORD: "synthetic-password" },
    {
      STAFF_DATABASE_USER: "synthetic_login",
      STAFF_DATABASE_PASSWORD: "synthetic-password",
      SUPABASE_DATABASE_URL: "",
    },
    {
      STAFF_DATABASE_USER: "synthetic_login",
      STAFF_DATABASE_PASSWORD: "synthetic-password",
      STAFF_DATABASE_URL: "postgresql://synthetic:synthetic@other.example.invalid/other",
    },
  ])("leaves incomplete or ambiguous credentials invalid for existing parsers: %j", (settings) => {
    const resolved = sharedSupabaseDatabaseEnvironment({ ...shared, ...settings }) as Record<
      string,
      string
    >;
    expect(() => new URL(resolved.STAFF_DATABASE_URL)).toThrow();
  });

  it("does not invent a connection from the shared defaults alone", () => {
    expect(sharedSupabaseDatabaseEnvironment(shared)).toEqual(shared);
  });

  it.each([
    "https://project.supabase.co",
    "postgresql://postgres:synthetic@database.example.invalid/postgres",
    "postgresql://synthetic@database.example.invalid/postgres",
    `${endpoint}?sslmode=disable`,
    `${endpoint}#fragment`,
    "postgresql://database.example.invalid/",
    "invalid",
  ])("rejects an invalid or credential-bearing shared endpoint %s", (value) => {
    expect(sharedDatabaseEndpointValid(value)).toBe(false);
  });

  it("accepts a credential-free direct or pooler endpoint", () => {
    expect(sharedDatabaseEndpointValid(endpoint)).toBe(true);
    expect(sharedDatabaseEndpointValid("postgresql://pooler.example.invalid:6543/postgres")).toBe(
      true,
    );
  });
});
