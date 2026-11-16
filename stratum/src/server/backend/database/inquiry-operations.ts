import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { z } from "zod";
import {
  inquiryReadCommand,
  inquiryChangeCommand,
  inquiryReply,
  inquirySubmission,
  inquiryReceipt,
  inquiryDeliveryEvidence,
  inquiryEvidenceReply,
  type InquiryDeliveryEvidence,
  type InquiryChangeCommand,
  type InquiryReadCommand,
  type InquirySubmission,
} from "../contracts/inquiry";
import type { InquiryDatabaseConfiguration } from "../security/inquiry-configuration";
import {
  requireVerifiedStaffIdentity,
  type VerifiedStaffIdentity,
} from "../../../lib/staff-live-identity";
import { consumeInquiryStepUp, type InquiryStepUpProof } from "../../../lib/staff-mfa";

const capabilities = {
  intake: {
    role: "stratum_inquiry_intake",
    signatures: ["app_private.inquiry_submit(jsonb)", "app_private.inquiry_confirm(text)"],
  },
  staff: {
    role: "stratum_inquiry_staff",
    signatures: [
      "app_private.inquiry_read(text,uuid,uuid,jsonb)",
      "app_private.inquiry_change(text,uuid,uuid,jsonb,uuid,uuid)",
    ],
  },
  delivery: {
    role: "stratum_inquiry_delivery",
    signatures: [
      "app_private.inquiry_delivery_claim(uuid,uuid,text)",
      "app_private.inquiry_delivery_evidence(jsonb)",
    ],
  },
} as const;
const confirmed = z.strictObject({ state: z.literal("confirmed") });
export const deliveryClaim = z.strictObject({
  state: z.literal("claimed"),
  id: z.string().uuid(),
  attemptId: z.string().uuid(),
  kind: z.enum(["reply", "verification"]),
  email: z.string().email().max(254),
  text: z.string().max(4000),
});
const authority = `SELECT current_user=$1 AND session_user<>current_user
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname NOT IN(session_user,current_user) AND pg_catalog.pg_has_role(session_user,oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class WHERE relowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc WHERE proowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_namespace n WHERE r.rolname IN(session_user,current_user)
 AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab') AND (pg_catalog.has_schema_privilege(r.oid,n.oid,'CREATE') OR n.nspname<>'app_private' AND pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE')))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
 AND ((c.relkind='S' AND pg_catalog.has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE')) OR c.relkind IN('r','p','v','m','f') AND
 (pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a
 WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND pg_catalog.has_column_privilege(r.oid,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES')))))
 AND (SELECT count(*)=2 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
 WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
 AND (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') AND
 (n.nspname<>'app_private' OR NOT p.prosecdef OR p.proowner<>'stratum_migrator'::regrole OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[] OR p.oid NOT IN($2::regprocedure,$3::regprocedure)))) AS allowed`;

async function execute<T>(
  configuration: InquiryDatabaseConfiguration,
  statement: string,
  values: unknown[],
  schema: z.ZodType<T>,
  mutation: boolean,
  fresh: () => void,
) {
  fresh();
  const url = new URL(configuration.databaseUrl),
    capability = capabilities[configuration.capability];
  const client = new Client({
    host: configuration.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-inquiry",
    ssl: {
      ca: configuration.databaseCa,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) =>
        checkServerIdentity(configuration.databaseHostname, cert),
    },
    sslnegotiation: "postgres",
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6000,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
  client.on("error", () => undefined);
  let dispatched = false,
    commitAttempted = false;
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query(`SET LOCAL ROLE ${capability.role}`);
    const check = await client.query<{ allowed: boolean }>(authority, [
      capability.role,
      ...capability.signatures,
    ]);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Inquiry authority unavailable.");
    fresh();
    dispatched = true;
    const result = await client.query<{ reply: string | null }>(
      `WITH evidence AS MATERIALIZED (${statement})
      SELECT CASE WHEN octet_length(reply::text)<=2097152 THEN reply::text ELSE NULL END AS reply FROM evidence`,
      values,
    );
    if (
      result.rows.length !== 1 ||
      typeof result.rows[0].reply !== "string" ||
      Buffer.byteLength(result.rows[0].reply, "utf8") > 2097152
    )
      throw new Error("Inquiry evidence unavailable.");
    const reply = schema.parse(JSON.parse(result.rows[0].reply));
    fresh();
    commitAttempted = true;
    const commit = await client.query("COMMIT");
    if (commit.command !== "COMMIT") throw new Error("Inquiry commit unconfirmed.");
    // A late identity/cancellation check must not erase acknowledged mutation storage evidence.
    if (!mutation) fresh();
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !commitAttempted &&
      ["22023", "22P02", "22007", "22008", "42501", "40001", "23505", "23514", "54000"].includes(
        code,
      )
    ) {
      try {
        if ((await client.query("ROLLBACK")).command === "ROLLBACK")
          return { state: "denied" } as const;
      } catch {
        /* Disconnection is not rollback acknowledgement. */
      }
    }
    return { state: mutation && dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}
const requestFresh = (request: Request) => {
  if (request.signal.aborted) throw new Error("Inquiry interrupted.");
};

/** Atomically stores a bounded anonymous inquiry with digest-bound idempotency and a nonauthorizing receipt. */
export function submitInquiry(
  config: InquiryDatabaseConfiguration,
  request: Request,
  submission: InquirySubmission,
) {
  if (config.capability !== "intake") throw new Error("Incorrect inquiry capability.");
  return execute(
    config,
    "SELECT app_private.inquiry_submit($1::jsonb) AS reply",
    [JSON.stringify(inquirySubmission.parse(submission))],
    inquiryReceipt,
    true,
    () => requestFresh(request),
  );
}
/** Consumes only an expiring contact-confirmation digest; it grants no membership or history ownership. */
export function confirmInquiry(
  config: InquiryDatabaseConfiguration,
  request: Request,
  digest: string,
) {
  if (config.capability !== "intake" || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error("Incorrect confirmation capability.");
  return execute(
    config,
    "SELECT app_private.inquiry_confirm($1::text) AS reply",
    [digest],
    confirmed,
    true,
    () => requestFresh(request),
  );
}
/** Purpose-filtered private list/detail/notices; reads never mark handled or renew private inactivity. */
export function readInquiries(
  config: InquiryDatabaseConfiguration,
  identity: VerifiedStaffIdentity,
  digest: string,
  command: InquiryReadCommand,
) {
  if (config.capability !== "staff" || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error("Incorrect inquiry capability.");
  const parsed = inquiryReadCommand.parse(command);
  return execute(
    config,
    "SELECT app_private.inquiry_read($1::text,$2::uuid,$3::uuid,$4::jsonb) AS reply",
    [digest, identity.userId, identity.authSessionId, JSON.stringify(parsed)],
    inquiryReply.refine(
      (reply) =>
        reply.state === (parsed.kind === "list" ? "listed" : parsed.kind) &&
        (reply.state !== "detail" || ("id" in parsed && reply.record.id === parsed.id)) &&
        (reply.state !== "messages" || ("id" in parsed && reply.inquiryId === parsed.id)),
    ),
    false,
    () => requireVerifiedStaffIdentity(identity),
  );
}
/** Commits reply/outbox/handling/authorization evidence for one exact native version and own TOTP. */
export function changeInquiry(
  config: InquiryDatabaseConfiguration,
  proof: InquiryStepUpProof,
  command: InquiryChangeCommand,
) {
  if (config.capability !== "staff") throw new Error("Incorrect inquiry capability.");
  const parsed = inquiryChangeCommand.parse(command);
  consumeInquiryStepUp(proof, parsed);
  return execute(
    config,
    "SELECT app_private.inquiry_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS reply",
    [
      proof.handleDigest,
      proof.identity.userId,
      proof.identity.authSessionId,
      JSON.stringify(parsed),
      proof.challengeId,
      proof.factorId,
    ],
    inquiryReply.refine(
      (reply) =>
        reply.state === "committed" &&
        reply.record.id === parsed.id &&
        reply.record.version === parsed.version + 1 &&
        (parsed.kind === "export"
          ? reply.export?.inquiryId === parsed.id
          : reply.export === undefined) &&
        (parsed.kind === "send"
          ? reply.messageId === parsed.messageId
          : parsed.kind === "reply" || parsed.kind === "request_verification"
            ? reply.messageId !== null
            : reply.messageId === null),
    ),
    true,
    () => requireVerifiedStaffIdentity(proof.identity),
  );
}
/** Claims one explicitly authorized message before any provider call; lost claim cannot be retried. */
export function claimInquiryDelivery(
  config: InquiryDatabaseConfiguration,
  request: Request,
  messageId: string,
  attemptId: string,
  verificationDigest: string | null,
) {
  if (config.capability !== "delivery") throw new Error("Incorrect inquiry capability.");
  const id = z.string().uuid();
  id.parse(messageId);
  id.parse(attemptId);
  if (verificationDigest !== null && !/^[a-f0-9]{64}$/.test(verificationDigest))
    throw new Error("Invalid confirmation digest.");
  return execute(
    config,
    "SELECT app_private.inquiry_delivery_claim($1::uuid,$2::uuid,$3::text) AS reply",
    [messageId, attemptId, verificationDigest],
    deliveryClaim.refine((reply) => reply.id === messageId && reply.attemptId === attemptId),
    true,
    () => requestFresh(request),
  );
}
/** Commits only sanitized provider evidence bound to the exact durable message/attempt.
 * @param evidence Authenticated send acceptance or header-authenticated, correlation-checked Brevo event; no recipient/body input.
 * @returns Acknowledged current native delivery state, denial or unknown; never an inbox guarantee.
 * @remarks Durable event IDs deduplicate callbacks. Lost commits are not replayed by this adapter.
 */
export function recordInquiryEvidence(
  config: InquiryDatabaseConfiguration,
  request: Request,
  evidence: InquiryDeliveryEvidence,
) {
  if (config.capability !== "delivery") throw new Error("Incorrect inquiry capability.");
  const parsed = inquiryDeliveryEvidence.parse(evidence);
  return execute(
    config,
    "SELECT app_private.inquiry_delivery_evidence($1::jsonb) AS reply",
    [JSON.stringify(parsed)],
    inquiryEvidenceReply.refine((reply) => reply.id === parsed.messageId),
    true,
    () => requestFresh(request),
  );
}

/** Records direct acknowledged provider acceptance, not destination-server or inbox delivery.
 * @returns Native evidence result; a late callback may already have established a stronger or negative state.
 */
export function recordInquiryDelivery(
  config: InquiryDatabaseConfiguration,
  request: Request,
  messageId: string,
  attemptId: string,
  providerId: string,
) {
  return recordInquiryEvidence(config, request, {
    messageId,
    attemptId,
    providerId,
    eventId: `acceptance/${attemptId}`,
    kind: "provider_accepted",
    occurredAt: new Date().toISOString(),
  });
}
