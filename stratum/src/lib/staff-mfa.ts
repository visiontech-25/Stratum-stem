import "server-only";

import { RequestDenied } from "./request-security";
import type { StaffAuthRequest } from "./staff-auth-request";
import { UUID } from "./staff-identity-validation";
import {
  requireStaffIdentityRequest,
  requireVerifiedStaffIdentity,
  runVerifiedStaffAuthOperation,
  verifyStaffTokenIdentity,
  type VerifiedStaffIdentity,
} from "./staff-live-identity";
import { StaffAuthDispatchFailure } from "./staff-auth-dispatch";
import { sessionOperationBinding, type StaffSessionCommand } from "./staff-session-contract";
import { staffFactorProjection, type StaffFactorProjection } from "./staff-factor-contract";
import { mediaCommand, type MediaCommand } from "./media-contract";
import { profileCommand, type ProfileCommand } from "./profile-contract";
import { planCommand, type PlanCommand } from "./plan-contract";
import { legalCommand, type LegalCommand } from "./legal-contract";
import { policyCommand, type PolicyCommand } from "./policy-contract";
import {
  inquiryChangeCommand,
  type InquiryChangeCommand,
} from "../server/backend/contracts/inquiry";
import { faqCommand, type FaqCommand } from "./faq-contract";
import { staffPolicyCommand, type StaffPolicyCommand } from "./staff-policy-contract";
import { memberCommand, type MemberCommand } from "./member-contract";
import { invitationCommand, type InvitationCommand } from "./invitation-contract";
import {
  invitationAcceptanceCommand,
  type InvitationAcceptanceCommand,
} from "./invitation-acceptance-contract";
import {
  customerEligibilityCommand,
  type CustomerEligibilityCommand,
} from "./customer-eligibility-contract";
import { supportChangeCommand, type SupportChangeCommand } from "./support-contract";
import { rightsChangeCommand, type RightsChangeCommand } from "./rights-contract";
import { contactCommand, type ContactCommand } from "./contact-settings-contract";
import { contentCommand, type ContentCommand } from "./content-contract";
import { iotCommand, type IotCommand } from "./iot-contract";
import {
  billingCommand,
  billingCostCommand,
  type BillingCommand,
  type BillingCostCommand,
} from "./billing-contract";
import { billingSettingsCommand, type BillingSettingsCommand } from "./billing-settings-contract";
import { createHash } from "node:crypto";

const billingSettingsProofs = new WeakSet<object>();
/** One-use own exact policy proof, separate from transfer reconciliation and every other domain. */
export type BillingSettingsStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies fresh own TOTP for a strict policy command; native cofounder/review/version checks remain independent.
 * @param auth Request-bound Auth context.
 * @param before Current signed/live admitted identity.
 * @param handleDigest SHA-256 private handle.
 * @param command Exact policy version/fields, never provider credentials.
 * @param code Fresh six-digit own TOTP.
 * @param factorId Loaded own verified factor UUID.
 * @returns Frozen one-use proof; verification failure writes no policy.
 */
export async function verifyBillingSettingsStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: BillingSettingsCommand,
  code: string,
  factorId: string,
): Promise<BillingSettingsStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(billingSettingsCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  billingSettingsProofs.add(proof);
  return proof;
}
/** Consumes only the same exact policy command once; reconciliation/changed/reused proofs are rejected. */
export function consumeBillingSettingsStepUp(
  proof: BillingSettingsStepUpProof,
  command: BillingSettingsCommand,
): void {
  if (
    !billingSettingsProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(billingSettingsCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const billingProofs = new WeakSet<object>();
/** One-use own exact billing proof; retained provider activation is not provider execution or generic ledger authority. */
export type BillingStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies fresh own TOTP for a strict reconciliation or recorded-cost command. Native authority remains independent.
 * @param auth Request-bound Auth context.
 * @param before Current signed/live admitted AAL2 identity.
 * @param handleDigest SHA-256 private handle.
 * @param command Exact versioned reconciliation/resolution or recorded-cost command with genuine reviews.
 * @param code Fresh six-digit own TOTP.
 * @param factorId Previously loaded own verified factor UUID.
 * @returns Frozen one-use proof; invalid/unacknowledged verification throws without a financial write.
 */
export async function verifyBillingStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: BillingCommand | BillingCostCommand,
  code: string,
  factorId: string,
): Promise<BillingStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const parsed =
    command.kind === "cost_save"
      ? billingCostCommand.parse(command)
      : billingCommand.parse(command);
  const commandDigest = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  billingProofs.add(proof);
  return proof;
}
/** Consumes only the same billing proof once; changed facts, another domain or a reused proof throws. */
export function consumeBillingStepUp(
  proof: BillingStepUpProof,
  command: BillingCommand | BillingCostCommand,
): void {
  const parsed =
    command.kind === "cost_save"
      ? billingCostCommand.parse(command)
      : billingCommand.parse(command);
  if (
    !billingProofs.delete(proof) ||
    proof.commandDigest !== createHash("sha256").update(JSON.stringify(parsed)).digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const iotProofs = new WeakSet<object>();
/** One-use proof for a server-built IoT command; never authorizes content publication or device actuation. */
export type IotStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verify own TOTP against the exact encrypted configuration or actual observed sample.
 * @param auth Request-bound staff Auth context.
 * @param before Signed/live admitted identity.
 * @param handleDigest SHA-256 private session handle.
 * @param command Strict native IoT command built by the server.
 * @param code Six-digit authenticator code.
 * @param factorId Previously loaded own factor UUID.
 * @returns Frozen one-use proof; throws on unavailable or denied verification.
 */
export async function verifyIotStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: IotCommand,
  code: string,
  factorId: string,
): Promise<IotStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(iotCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  iotProofs.add(proof);
  return proof;
}
/** Consume this proof once for the same command; changed versions, data or cross-domain/replayed proofs throw. */
export function consumeIotStepUp(proof: IotStepUpProof, command: IotCommand): void {
  if (
    !iotProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(iotCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const contentProofs = new WeakSet<object>();
/** One-use exact portal/record/version/content proof, not booking, billing or generic table authority. */
export type ContentStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies fresh own TOTP for a validated exact content command; native permission and replay checks remain independent.
 * @param auth Request-bound Auth context.
 * @param before Current signed/live admitted identity.
 * @param handleDigest SHA-256 private handle digest.
 * @param command Strict portal command including expected version and reviewed fields.
 * @param code Fresh six-digit own TOTP.
 * @param factorId Previously loaded own verified factor UUID.
 * @returns Frozen one-use proof; unavailable/unacknowledged verification throws without authorizing a mutation.
 */
export async function verifyContentStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: ContentCommand,
  code: string,
  factorId: string,
): Promise<ContentStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(contentCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  contentProofs.add(proof);
  return proof;
}
/** Consumes only the same content command proof once; altered portal/version/fields or another domain proof throws. */
export function consumeContentStepUp(proof: ContentStepUpProof, command: ContentCommand): void {
  if (
    !contentProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(contentCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const contactProofs = new WeakSet<object>();
/** One-use own contact-command proof, never generic setting, mail, booking or customer authority. */
export type ContactStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies fresh own TOTP for fixed contact fields and expected version.
 * @param auth Request-bound Auth context.
 * @param before Current signed/live admitted own identity.
 * @param handleDigest Lowercase SHA-256 of the private handle.
 * @param command Strict contact operation; its reference is not proof of a real organizational review.
 * @param code Fresh six-digit own TOTP.
 * @param factorId Previously loaded own verified factor UUID.
 * @returns Frozen one-use proof; invalid or unconfirmed verification throws and authorizes no mutation.
 */
export async function verifyContactStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: ContactCommand,
  code: string,
  factorId: string,
): Promise<ContactStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(contactCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  contactProofs.add(proof);
  return proof;
}
/** Consumes only the exact contact proof once; altered versions/content or other domain proofs throw RequestDenied. */
export function consumeContactStepUp(proof: ContactStepUpProof, command: ContactCommand): void {
  if (
    !contactProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(contactCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const rightsProofs = new WeakSet<object>();
/** Request-only exact rights proof, including separately reviewed native-owner page release; never email/arbitrary recipient or deletion authority. */
export type RightsStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies fresh own TOTP for one strict request/version/decision command.
 * @param auth Request-bound native Auth context.
 * @param before Current signed/live own identity; native cofounder authority remains independent.
 * @param handleDigest SHA-256 lowercase private handle digest.
 * @param command Exact reviewed rights command, not evidence of genuine legal review.
 * @param code Fresh own six-digit TOTP.
 * @param factorId Own previously loaded verified native factor UUID.
 * @returns A frozen one-use proof; invalid/unconfirmed verification throws without authorizing triage.
 */
export async function verifyRightsStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: RightsChangeCommand,
  code: string,
  factorId: string,
): Promise<RightsStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(rightsChangeCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  rightsProofs.add(proof);
  return proof;
}
/** Consumes only this exact rights proof once; changed fields or another domain proof throw RequestDenied. */
export function consumeRightsStepUp(proof: RightsStepUpProof, command: RightsChangeCommand): void {
  if (
    !rightsProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(rightsChangeCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const supportProofs = new WeakSet<object>();
/** Request-only exact support proof; cannot authorize customer eligibility, mail or rights fulfillment. */
export type SupportStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies fresh own TOTP for one strict report/version/handling command.
 * @returns Same-request single-use proof; native current purpose/assignment and replay checks remain mandatory.
 * @throws RequestDenied or StaffAuthDispatchFailure when own verification is invalid or unconfirmed.
 */
export async function verifySupportStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: SupportChangeCommand,
  code: string,
  factorId: string,
): Promise<SupportStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(supportChangeCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  supportProofs.add(proof);
  return proof;
}
/** Consumes this exact support proof once; modified command fields and other domain proofs are denied. */
export function consumeSupportStepUp(
  proof: SupportStepUpProof,
  command: SupportChangeCommand,
): void {
  if (
    !supportProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(supportChangeCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const customerEligibilityProofs = new WeakSet<object>();
/** One-use own exact eligibility review/version/expiry/reference proof; cannot authorize customer/staff account creation. */
export type CustomerEligibilityProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies fresh own TOTP for independent identity-bound adult review/revocation, retaining native cofounder authority checks.
 * @returns Same-request one-use proof, not evidence that an adult/identity review actually occurred.
 * @throws RequestDenied or StaffAuthDispatchFailure for invalid or unconfirmed own verification.
 */
export async function verifyCustomerEligibilityStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: CustomerEligibilityCommand,
  code: string,
  factorId: string,
): Promise<CustomerEligibilityProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(customerEligibilityCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  customerEligibilityProofs.add(proof);
  return proof;
}
/** Consumes only this exact eligibility proof once; changed identity/version/review/expiry or another capability proof is denied. */
export function consumeCustomerEligibilityStepUp(
  proof: CustomerEligibilityProof,
  command: CustomerEligibilityCommand,
): void {
  if (
    !customerEligibilityProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(customerEligibilityCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const invitationAcceptanceProofs = new WeakSet<object>();
/** Request-only exact intended invitation/document/token-digest proof, distinct from inviter/member authority. */
export type InvitationAcceptanceProof = Readonly<{
  identity: VerifiedStaffIdentity;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies own fresh TOTP for explicit exact invitation acceptance without an already-admitted handle.
 * @returns One-use same-request proof; native intended UUID/token/current inviter/documents/version remain mandatory.
 * @throws RequestDenied or StaffAuthDispatchFailure; no pending membership is granted on error.
 */
export async function verifyInvitationAcceptanceStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  command: InvitationAcceptanceCommand,
  code: string,
  factorId: string,
): Promise<InvitationAcceptanceProof> {
  requireStaffIdentityRequest(auth, before);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(invitationAcceptanceCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, commandDigest });
  invitationAcceptanceProofs.add(proof);
  return proof;
}
/** Consumes only the exact intended-recipient proof once; inviter/member/provider proofs cannot substitute. */
export function consumeInvitationAcceptanceStepUp(
  proof: InvitationAcceptanceProof,
  command: InvitationAcceptanceCommand,
): void {
  if (
    !invitationAcceptanceProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(invitationAcceptanceCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const invitationProofs = new WeakSet<object>();
/** Exact staff invitation command proof, independent from member-access and every other domain proof. */
export type InvitationStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies own fresh TOTP for exact intended-identity invitation create/rotation/revoke/delivery authorization.
 * @returns One-use request-bound command proof; native current owner/cofounder/version checks remain independent.
 * @throws RequestDenied or StaffAuthDispatchFailure for invalid/unconfirmed verification; grants no recipient membership.
 */
export async function verifyInvitationStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: InvitationCommand,
  code: string,
  factorId: string,
): Promise<InvitationStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(invitationCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  invitationProofs.add(proof);
  return proof;
}
/** Consumes the exact staff invitation proof once; no recipient acceptance, member-access or provider proof can substitute. */
export function consumeInvitationStepUp(
  proof: InvitationStepUpProof,
  command: InvitationCommand,
): void {
  if (
    !invitationProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(invitationCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const memberProofs = new WeakSet<object>();
/** One-use exact member access/version/fields proof; cannot authorize invitations, ownership or another branch. */
export type MemberStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;
/** Verifies fresh own TOTP for exact member role/section/deactivation/reactivation fields.
 * @returns Same-request proof; native persisted classification/owner/version and replay remain independent.
 * @throws RequestDenied or StaffAuthDispatchFailure; unconfirmed verification authorizes no change.
 */
export async function verifyMemberStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: MemberCommand,
  code: string,
  factorId: string,
): Promise<MemberStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(memberCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  memberProofs.add(proof);
  return proof;
}
/** Consumes only this exact member command once; altered fields/version/target or a different proof registry is denied. */
export function consumeMemberStepUp(proof: MemberStepUpProof, command: MemberCommand): void {
  if (
    !memberProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(memberCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const staffPolicyProofs = new WeakSet<object>();
/** Server-only exact own-policy proof; only its dedicated WeakSet registry can authorize consumption. */
export type StaffPolicyStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Binds fresh own TOTP to exact current staff terms/privacy acknowledgement before private admission.
 * @returns A one-use same-request proof; it grants neither membership nor an admitted handle.
 * @throws RequestDenied or StaffAuthDispatchFailure for invalid, failed or unknown verification.
 * @example await verifyStaffPolicyStepUp(auth, identity, command, code, factorId)
 */
export async function verifyStaffPolicyStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  command: StaffPolicyCommand,
  code: string,
  factorId: string,
): Promise<StaffPolicyStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(staffPolicyCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, commandDigest });
  staffPolicyProofs.add(proof);
  return proof;
}

/** Consumes only the exact staff-policy proof once; publication/inquiry/session proofs cannot substitute. */
export function consumeStaffPolicyStepUp(
  proof: StaffPolicyStepUpProof,
  command: StaffPolicyCommand,
): void {
  if (
    !staffPolicyProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(staffPolicyCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const staffLegalProofs = new WeakSet<object>();
/** Server-only exact staff-document proof, distinct from customer legal and own-policy acceptance registries. */
export type StaffLegalStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Verifies exact staff-document draft/approval/replacement with fresh own TOTP, never customer publication or acceptance.
 * @returns One-use same-request/version/fields/predecessor proof for the dedicated staff legal capability.
 * @throws RequestDenied or StaffAuthDispatchFailure when verification fails or is unknown.
 */
export async function verifyStaffLegalStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: LegalCommand,
  code: string,
  factorId: string,
): Promise<StaffLegalStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(legalCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  staffLegalProofs.add(proof);
  return proof;
}

/** Consumes only the exact staff publication proof; an own-policy acknowledgement proof cannot substitute. */
export function consumeStaffLegalStepUp(proof: StaffLegalStepUpProof, command: LegalCommand): void {
  if (
    !staffLegalProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(legalCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const proofs = new WeakSet<object>();
const mediaProofs = new WeakSet<object>();
const profileProofs = new WeakSet<object>();
const planProofs = new WeakSet<object>();
const legalProofs = new WeakSet<object>();
const policyProofs = new WeakSet<object>();
const inquiryProofs = new WeakSet<object>();
export type InquiryStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Verifies own TOTP for an exact inquiry/status/reply/send/retention/hold/export/anonymization command, never editable recipients or another branch.
 * @returns One-use request-bound proof; failed/unknown verification grants no mutation.
 * @example await verifyInquiryStepUp(auth, identity, digest, command, code, factorId)
 */
export async function verifyInquiryStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: InquiryChangeCommand,
  code: string,
  factorId: string,
): Promise<InquiryStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const commandDigest = createHash("sha256")
    .update(JSON.stringify(inquiryChangeCommand.parse(command)))
    .digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  inquiryProofs.add(proof);
  return proof;
}

/** Consumes only the exact command's proof once; altered text/target/version/purpose fails closed. */
export function consumeInquiryStepUp(
  proof: InquiryStepUpProof,
  command: InquiryChangeCommand,
): void {
  if (
    !inquiryProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(inquiryChangeCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

const faqProofs = new WeakSet<object>();
/** One-use own-session FAQ proof; revert binds current/source versions and the new genuine review reference. */
export type FaqStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Verifies fresh own TOTP bound to one strict FAQ content/publication/revert command.
 * @param auth Request-bound Auth dispatcher; no privileged provider credential.
 * @param before Current signed/live same-session native AAL2 identity.
 * @param handleDigest SHA-256 private handle digest.
 * @param command Exact current version/content or earlier source and new genuine review reference.
 * @param code Fresh six-digit own TOTP, not stored.
 * @param factorId Exact admitted verified own factor UUID.
 * @returns One-use same-session proof; no staff/legal/billing proof can substitute.
 * @throws RequestDenied or StaffAuthDispatchFailure; unknown verification cannot authorize a write.
 */
export async function verifyFaqStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: FaqCommand,
  code: string,
  factorId: string,
): Promise<FaqStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const parsed = faqCommand.parse(command);
  const commandDigest = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  faqProofs.add(proof);
  return proof;
}

/** Consumes this exact FAQ proof once; changed fields, operation or record/version are denied. */
export function consumeFaqStepUp(proof: FaqStepUpProof, command: FaqCommand): void {
  if (
    !faqProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(faqCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

export type PolicyStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Binds own acknowledged TOTP to one exact customer policy command, not identity eligibility or consent.
 * @returns One-use same-session proof binding record/version/notice/document references/predecessor.
 * @throws RequestDenied or StaffAuthDispatchFailure; unknown verification cannot authorize publication.
 */
export async function verifyPolicyStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: PolicyCommand,
  code: string,
  factorId: string,
): Promise<PolicyStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const parsed = policyCommand.parse(command);
  const commandDigest = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  policyProofs.add(proof);
  return proof;
}

/** Consumes only this exact policy command's proof; legal/billing/staff proofs are not interchangeable. */
export function consumePolicyStepUp(proof: PolicyStepUpProof, command: PolicyCommand): void {
  if (
    !policyProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(policyCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

export type LegalStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Binds own acknowledged TOTP to one customer legal draft/approval/replacement, never staff admission.
 * @returns One-use same-session proof bound to record, version, predecessor and all document fields.
 * @throws RequestDenied or StaffAuthDispatchFailure; unknown verification cannot authorize publication.
 */
export async function verifyLegalStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: LegalCommand,
  code: string,
  factorId: string,
): Promise<LegalStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const parsed = legalCommand.parse(command);
  const commandDigest = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  legalProofs.add(proof);
  return proof;
}

/** Consumes only this exact legal command's proof; other purposes cannot be substituted. */
export function consumeLegalStepUp(proof: LegalStepUpProof, command: LegalCommand): void {
  if (
    !legalProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(legalCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

export type PlanStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Verifies own acknowledged TOTP for one exact pricing command, not a payment/mandate operation.
 * @returns One-use same-session server proof bound to kind, plan ID, version and all proposed fields.
 * @throws RequestDenied or StaffAuthDispatchFailure; uncertain MFA cannot authorize a price change.
 */
export async function verifyPlanStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: PlanCommand,
  code: string,
  factorId: string,
): Promise<PlanStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const parsed = planCommand.parse(command);
  const commandDigest = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  planProofs.add(proof);
  return proof;
}

/** Consumes only this plan command's proof; other branch proofs cannot be substituted. */
export function consumePlanStepUp(proof: PlanStepUpProof, command: PlanCommand): void {
  if (
    !planProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(planCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

export type ProfileStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Binds own acknowledged TOTP/same-session identity to one strict own-profile or team command.
 * @returns One-use server-only proof, not membership, another person's opt-in or SQL authority.
 * @throws RequestDenied or StaffAuthDispatchFailure; failed/unknown MFA never allows publication.
 */
export async function verifyProfileStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: ProfileCommand,
  code: string,
  factorId: string,
): Promise<ProfileStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const parsed = profileCommand.parse(command);
  const commandDigest = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  profileProofs.add(proof);
  return proof;
}

/** Consumes this exact profile command's proof; media/security proofs cannot be substituted. */
export function consumeProfileStepUp(proof: ProfileStepUpProof, command: ProfileCommand): void {
  if (
    !profileProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(profileCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

/** One-use current own-session media proof; revert binds current/source versions and renewed rights review. */
export type MediaStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  commandDigest: string;
  challengeId: string;
  factorId: string;
}>;

/** Verifies own TOTP and binds the acknowledged same-session identity to one exact media command.
 * @param command Strict portal/current version/content or earlier source/new rights review; any change invalidates proof.
 * @returns One-use server-only proof. SQL must still check authority, challenge time and replay.
 * @throws RequestDenied or StaffAuthDispatchFailure; provider uncertainty never confirms publication.
 */
export async function verifyMediaStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: MediaCommand,
  code: string,
  factorId: string,
): Promise<MediaStepUpProof> {
  requireStaffIdentityRequest(auth, before, true);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new RequestDenied(400);
  const parsed = mediaCommand.parse(command);
  const commandDigest = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({ ...verification, handleDigest, commandDigest });
  mediaProofs.add(proof);
  return proof;
}

/** Consumes only the same immutable command's proof; cannot grant session/security operations. */
export function consumeMediaStepUp(proof: MediaStepUpProof, command: MediaCommand): void {
  if (
    !mediaProofs.delete(proof) ||
    proof.commandDigest !==
      createHash("sha256")
        .update(JSON.stringify(mediaCommand.parse(command)))
        .digest("hex")
  )
    throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}

function unconfirmed(auth: StaffAuthRequest, operation: "factors" | "challenge" | "verify"): never {
  auth.suppressAuthCookiePublication();
  throw new StaffAuthDispatchFailure(operation, "attempted");
}

export type StaffStepUpProof = Readonly<{
  identity: VerifiedStaffIdentity;
  handleDigest: string;
  operation: string;
  target: string;
  challengeId: string;
  factorId: string;
}>;

/** Read only this verified identity's current TOTP factors; never publish provider metadata. */
export async function listAdmissionTotpFactors(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
): Promise<StaffFactorProjection> {
  requireStaffIdentityRequest(auth, before);
  const reply = await runVerifiedStaffAuthOperation(auth, before, { kind: "factors" }, () =>
    auth.client.auth.mfa.listFactors(),
  );
  if (reply.error !== null || !Array.isArray(reply.data?.totp) || reply.data.totp.length > 10)
    return unconfirmed(auth, "factors");
  const factors = reply.data.totp
    .filter(
      (candidate) =>
        candidate !== null &&
        typeof candidate === "object" &&
        candidate.status === "verified" &&
        typeof candidate.id === "string" &&
        UUID.test(candidate.id),
    )
    .map(({ id }) => ({ id }));
  const parsed = staffFactorProjection.safeParse({ factors });
  if (!parsed.success) return unconfirmed(auth, "factors");
  // A factor reply cannot outlive the token association that authorized the read.
  requireStaffIdentityRequest(auth, before);
  return parsed.data;
}

/** Challenge IDs are obtained here from Auth; the selected ID must match a current own factor. */
async function verifyTotp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  code: string,
  selectedFactorId: string,
) {
  requireStaffIdentityRequest(auth, before);
  if (
    typeof code !== "string" ||
    !/^\d{6}$/.test(code) ||
    typeof selectedFactorId !== "string" ||
    !UUID.test(selectedFactorId)
  )
    throw new RequestDenied(400);
  const factors = await listAdmissionTotpFactors(auth, before);
  const factor = factors.factors.find((candidate) => candidate.id === selectedFactorId);
  if (!factor) throw new RequestDenied(403);
  const challenge = await runVerifiedStaffAuthOperation(
    auth,
    before,
    { kind: "challenge", factorId: factor.id },
    () => auth.client.auth.mfa.challenge({ factorId: factor.id }),
  );
  if (
    challenge.error !== null ||
    !challenge.data ||
    challenge.data.type !== "totp" ||
    typeof challenge.data.id !== "string" ||
    !UUID.test(challenge.data.id)
  )
    return unconfirmed(auth, "challenge");
  // Do not submit the code if the original token association expired while challenging.
  requireStaffIdentityRequest(auth, before);
  const verified = await runVerifiedStaffAuthOperation(
    auth,
    before,
    { kind: "verify", factorId: factor.id, challengeId: challenge.data.id, code },
    () =>
      auth.client.auth.mfa.verify({ factorId: factor.id, challengeId: challenge.data.id, code }),
  );
  if (
    verified.error !== null ||
    typeof verified.data?.access_token !== "string" ||
    !verified.data.access_token
  )
    return unconfirmed(auth, "verify");
  try {
    // Associate only the acknowledged MFA token; returned metadata/storage is not authority.
    const identity = await verifyStaffTokenIdentity(auth, verified.data.access_token);
    requireVerifiedStaffIdentity(identity);
    if (identity.userId !== before.userId || identity.authSessionId !== before.authSessionId)
      throw new RequestDenied(403);
    return { identity, challengeId: challenge.data.id, factorId: factor.id };
  } catch {
    return unconfirmed(auth, "verify");
  }
}

export async function verifyAdmissionTotp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  code: string,
  factorId: string,
) {
  return (await verifyTotp(auth, before, code, factorId)).identity;
}

export async function verifySessionStepUp(
  auth: StaffAuthRequest,
  before: VerifiedStaffIdentity,
  handleDigest: string,
  command: StaffSessionCommand,
  code: string,
  factorId: string,
): Promise<StaffStepUpProof> {
  const binding = sessionOperationBinding(command, before.userId);
  if (!binding.stepUp || typeof handleDigest !== "string" || !/^[a-f0-9]{64}$/.test(handleDigest))
    throw new RequestDenied(400);
  const verification = await verifyTotp(auth, before, code, factorId);
  const proof = Object.freeze({
    ...verification,
    handleDigest,
    operation: binding.operation,
    target: binding.target,
  });
  proofs.add(proof);
  return proof;
}

export function consumeStepUpProof(proof: StaffStepUpProof): void {
  if (!proofs.delete(proof)) throw new RequestDenied(403);
  requireVerifiedStaffIdentity(proof.identity);
}
