"use client";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
import { z } from "zod";
import { accountBoundedJson } from "@/lib/account-browser-http";
import {
  paymentCommand,
  validatePaymentReply,
  type PaymentCommand,
  type PaymentReply,
} from "@/lib/payment-contract";
import {
  checkoutCommand,
  validateCheckoutReply,
  type CheckoutCommand,
  type CheckoutReply,
} from "@/lib/checkout-contract";
import { formatPlanAmount } from "@/lib/public-plan-contract";

type Record = Extract<PaymentReply, { state: "committed" }>["record"];
type Reminder = Extract<PaymentReply, { state: "reminder" }>["record"];
type ReminderChoice = Extract<PaymentReply, { state: "reminder_preference" }>;
const preparation = z.strictObject({
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
  captchaSiteKey: z.string().max(128),
  captchaBinding: z.string().max(512),
});
/** Explicit bounded owned obligations, one-shot checkout and retained recovery; no mount reads or automatic payment.
 * @param enabled Configuration availability only, not identity or payment authority.
 * @param checkoutEnabled Independent default-off checkout prerequisites; never enables the owned reader.
 * @param googlePayEnabled Default-off merchant/wallet presentation review for new checkout. Backend enablement
 * and native ownership/policy are checked independently; existing retained checkout recovery does not need this flag.
 * @param reminderEnabled Independent default-off reminder read/choice reviews, never receipt consent or send authority.
 * @param reference Optional canonical nonauthorizing selector from the owned pay route.
 * @param renewalReference Optional owned prior-period selector, never proof of confirmation or ownership.
 * @param plan Optional current public ID/version for creating an obligation, never a price.
 * @remarks Five-minute/hide/pagehide/restore cleanup; one request; unknown writes lock further changes.
 * Explicit status refresh reads the first account page or owned detail every 30 seconds until the
 * original presentation expires. It stops on another operation or any failed read, never calls a
 * payment provider, extends the presentation lifetime or unlocks an uncertain change.
 * Native policy and price are independent. Receipt choices cannot change queued mail or authorize sending.
 * Reminder-only reads never redisplay a stale agreement; their minimal choice acknowledgements need another explicit read.
 * Separate opt-in defaults off, never carries into renewal, and can withdraw after the notice window closes;
 * withdrawal cannot recall a dispatch already released. No render/mount private read or automatic renewal occurs.
 * Codes report evidence even after due on still-open manual agreements; they never extend the original
 * transfer window, confirm payment/period/enrollment or reopen closed/rejected records.
 */
export function OwnedPaymentControl({
  enabled,
  checkoutEnabled = false,
  googlePayEnabled = false,
  reminderEnabled = false,
  reference = null,
  renewalReference = null,
  plan,
}: {
  enabled: boolean;
  checkoutEnabled?: boolean;
  googlePayEnabled?: boolean;
  reminderEnabled?: boolean;
  reference?: string | null;
  renewalReference?: string | null;
  plan?: { id: string; version: number };
}) {
  const [records, setRecords] = useState<Record[]>([]),
    [selected, setSelected] = useState<Record | null>(null);
  const [reminder, setReminder] = useState<Reminder | null>(null),
    [reminderChoice, setReminderChoice] = useState<ReminderChoice | null>(null);
  const [policyVersion, setPolicyVersion] = useState<string | null>(null),
    [next, setNext] = useState<string | null>(null);
  const [read, setRead] = useState(false);
  const [presentationTime, setPresentationTime] = useState(0);
  const [absentPaymentReference, setAbsentPaymentReference] = useState<string | null>(null);
  const [availability, setAvailability] = useState<{
    agreementEnabled: boolean;
    renewalEnabled: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshAvailable, setRefreshAvailable] = useState(false);
  const [checkout, setCheckout] = useState<Extract<
    CheckoutReply,
    { state: "checkout" | "retained" }
  > | null>(null);
  const [message, setMessage] = useState(
    "No private obligations requested. Live payments and confirmation are not verified.",
  );
  const region = useRef<HTMLDivElement>(null),
    code = useRef<HTMLInputElement>(null),
    checkoutLink = useRef<HTMLAnchorElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    uncertain = useRef(false),
    attemptedMutation = useRef(false);
  const expiresAt = useRef(0),
    expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshDeadline = useRef(0);
  const clearPresentation = useCallback(() => {
    if (region.current) region.current.hidden = true;
    if (checkoutLink.current) {
      checkoutLink.current.removeAttribute("href");
      checkoutLink.current.hidden = true;
    }
    if (code.current) code.current.value = "";
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
    expiresAt.current = 0;
    setRecords([]);
    setSelected(null);
    setReminder(null);
    setReminderChoice(null);
    setPolicyVersion(null);
    setNext(null);
    setCheckout(null);
    setRead(false);
    setAbsentPaymentReference(null);
    setAvailability(null);
    setRefreshAvailable(false);
  }, []);
  const clear = useCallback(() => {
    if (pending.current && attemptedMutation.current) {
      uncertain.current = true;
      setLocked(true);
    }
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    attemptedMutation.current = false;
    refreshDeadline.current = 0;
    setRefreshing(false);
    clearPresentation();
    setBusy(false);
    setMessage(
      uncertain.current
        ? "Interrupted change: outcome unknown. Do not repeat it or create a replacement."
        : "Private presentation cleared. Read explicitly again.",
    );
  }, [clearPresentation]);
  useEffect(() => {
    const presentation = region.current,
      link = checkoutLink.current,
      input = code.current;
    const requestGeneration = generation,
      request = pending,
      mutation = attemptedMutation,
      deadline = expiresAt,
      timer = expiry;
    let active = true;
    const initialGeneration = requestGeneration.current;
    // Hide retained DOM immediately; state clearing follows outside the effect's synchronous setup.
    if (presentation) presentation.hidden = true;
    if (link) {
      link.removeAttribute("href");
      link.hidden = true;
    }
    if (input) input.value = "";
    queueMicrotask(() => {
      if (active && requestGeneration.current === initialGeneration) clear();
    });
    const hidden = () => {
      if (document.visibilityState !== "visible") clear();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restored);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restored);
      if (request.current && mutation.current) {
        uncertain.current = true;
        setLocked(true);
      }
      requestGeneration.current++;
      request.current?.abort();
      request.current = null;
      mutation.current = false;
      if (presentation) presentation.hidden = true;
      if (link) {
        link.removeAttribute("href");
        link.hidden = true;
      }
      if (input) input.value = "";
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      deadline.current = 0;
    };
  }, [
    clear,
    enabled,
    checkoutEnabled,
    reminderEnabled,
    reference,
    renewalReference,
    plan?.id,
    plan?.version,
  ]);
  useEffect(() => {
    if (!read) return;
    const boundaries = [selected?.dueAt, selected?.subscription?.endsAt, reminder?.expiresAt]
      .filter((value): value is string => value !== undefined)
      .map(Date.parse)
      .filter((value) => value > presentationTime);
    if (!boundaries.length) return;
    const timer = setTimeout(
      () => setPresentationTime(Date.now()),
      Math.min(300000, Math.max(0, Math.min(...boundaries) - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [read, selected, reminder, presentationTime]);
  async function perform(candidate: PaymentCommand | CheckoutCommand, statusRefresh = false) {
    const providerOperation =
      candidate.kind === "paystack_initialize" ||
      candidate.kind === "paystack_recover" ||
      candidate.kind === "paystack_verify";
    const ownedRead =
      candidate.kind === "payment_read" || candidate.kind === "payment_reminder_read";
    const reminderOperation =
      candidate.kind === "payment_reminder_read" ||
      candidate.kind === "payment_reminder_preference";
    const snapshotDeadline = expiresAt.current;
    if (
      !enabled ||
      (providerOperation && !checkoutEnabled) ||
      (reminderOperation && !reminderEnabled) ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (!ownedRead && (uncertain.current || snapshotDeadline <= Date.now()))
    )
      return;
    if (
      statusRefresh &&
      (candidate.kind !== "payment_read" ||
        candidate.after !== null ||
        candidate.reference !== reference ||
        plan ||
        refreshDeadline.current <= Date.now() ||
        snapshotDeadline <= Date.now())
    ) {
      clear();
      return;
    }
    if (!statusRefresh) {
      refreshDeadline.current = 0;
      setRefreshing(false);
    }
    const command = providerOperation
      ? checkoutCommand.parse(candidate)
      : paymentCommand.parse(candidate);
    if (
      command.kind === "payment_read" &&
      command.after &&
      (expiresAt.current <= Date.now() || command.after !== next)
    )
      return;
    const prior = selected,
      priorReminder = reminder;
    if (
      command.kind === "payment_reminder_read" &&
      command.reference !== reference &&
      command.reference !== renewalReference &&
      !(
        snapshotDeadline > Date.now() &&
        ((prior?.reference === command.reference &&
          prior.status === "confirmed" &&
          prior.subscription) ||
          records.some(
            (row) =>
              row.reference === command.reference && row.status === "confirmed" && row.subscription,
          ) ||
          priorReminder?.reference === command.reference ||
          reminderChoice?.reference === command.reference)
      )
    )
      return;
    if (
      command.kind === "payment_reminder_preference" &&
      (!priorReminder ||
        priorReminder.reference !== command.reference ||
        priorReminder.preference.version !== command.version ||
        priorReminder.preference.version >= 100 ||
        priorReminder.preference.delivery === command.delivery ||
        (command.delivery === "verified_email" &&
          (!priorReminder.emailChoiceAvailable ||
            priorReminder.preference.version >= 99 ||
            priorReminder.attempt !== null ||
            Date.parse(priorReminder.expiresAt) <= Date.now())))
    )
      return;
    if (
      command.kind === "paystack_initialize" &&
      (!prior ||
        prior.reference !== command.reference ||
        prior.version !== 1 ||
        prior.status !== "pending" ||
        prior.method !== "mpesa_till" ||
        !prior.allowedMethods.paystack ||
        Date.parse(prior.dueAt) <= Date.now())
    )
      return;
    if (
      command.kind === "payment_submit" &&
      (!prior ||
        prior.reference !== command.reference ||
        prior.version !== command.version ||
        prior.status !== "pending" ||
        prior.method !== "mpesa_till" ||
        !prior.allowedMethods.manual)
    )
      return;
    if (
      (command.kind === "paystack_recover" || command.kind === "paystack_verify") &&
      (!prior ||
        prior.reference !== command.reference ||
        prior.version !== 1 ||
        prior.status !== "pending" ||
        prior.method !== "paystack" ||
        (command.kind === "paystack_recover" && Date.parse(prior.dueAt) <= Date.now()))
    )
      return;
    if (
      (command.kind === "payment_cancel" || command.kind === "payment_expire") &&
      (!prior ||
        prior.reference !== command.reference ||
        prior.status !== "pending" ||
        prior.version !== 1 ||
        prior.method !== "mpesa_till" ||
        (command.kind === "payment_expire" && Date.parse(prior.dueAt) > Date.now()))
    )
      return;
    if (
      command.kind === "payment_receipt_preference" &&
      (!prior ||
        prior.reference !== command.reference ||
        !["pending", "submitted"].includes(prior.status) ||
        prior.receiptPreference.version !== command.version ||
        prior.receiptPreference.delivery === command.delivery ||
        (command.delivery === "verified_email" && prior.receiptDelivery !== "verified_email"))
    )
      return;
    if (
      command.kind === "payment_create" &&
      (!availability?.agreementEnabled ||
        !plan ||
        command.planId !== plan.id ||
        command.planVersion !== plan.version ||
        command.policyVersion !== policyVersion)
    )
      return;
    if (
      command.kind === "payment_renew" &&
      (!availability?.renewalEnabled ||
        !prior ||
        prior.reference !== command.reference ||
        prior.reference !== renewalReference ||
        prior.status !== "confirmed" ||
        prior.version !== 3 ||
        !prior.subscription ||
        Date.parse(prior.subscription.endsAt) > Date.now() ||
        !plan ||
        plan.id !== prior.planId ||
        command.planId !== plan.id ||
        command.planVersion !== plan.version ||
        command.policyVersion !== policyVersion)
    )
      return;
    const controller = new AbortController(),
      own = ++generation.current;
    pending.current = controller;
    attemptedMutation.current = false;
    clearPresentation();
    setBusy(true);
    const current = () =>
      own === generation.current &&
      pending.current === controller &&
      !controller.signal.aborted &&
      document.visibilityState === "visible";
    try {
      const prepared = await accountBoundedJson(
        "/api/account/csrf",
        { method: "GET" },
        controller.signal,
        8000,
      );
      if (!current() || prepared.status !== 200) throw new Error();
      const csrf = preparation.parse(prepared.body).csrf;
      const form = new URLSearchParams({ csrf, command: JSON.stringify(command) });
      if (
        (!ownedRead && snapshotDeadline <= Date.now()) ||
        (statusRefresh && refreshDeadline.current <= Date.now()) ||
        (command.kind === "payment_read" && command.after && snapshotDeadline <= Date.now()) ||
        (command.kind === "payment_reminder_read" &&
          command.reference !== reference &&
          command.reference !== renewalReference &&
          snapshotDeadline <= Date.now()) ||
        (command.kind === "payment_reminder_preference" &&
          command.delivery === "verified_email" &&
          (!priorReminder || Date.parse(priorReminder.expiresAt) <= Date.now())) ||
        ((command.kind === "paystack_initialize" || command.kind === "paystack_recover") &&
          (!prior || Date.parse(prior.dueAt) <= Date.now()))
      )
        throw new Error();
      attemptedMutation.current = !ownedRead && command.kind !== "paystack_recover";
      const response = await accountBoundedJson(
        providerOperation ? "/api/account/checkout" : "/api/account/payments",
        {
          method: "POST",
          body: form,
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        },
        controller.signal,
        45000,
        providerOperation ? 16_384 : 1_048_576,
      );
      if (!current()) throw new Error();
      setPresentationTime(Date.now());
      if (
        command.kind === "paystack_initialize" ||
        command.kind === "paystack_recover" ||
        command.kind === "paystack_verify"
      ) {
        const reply = validateCheckoutReply(response.status, response.body, command);
        if (reply.state === "unknown") {
          if (command.kind !== "paystack_recover") {
            uncertain.current = true;
            setLocked(true);
          }
          setMessage(
            command.kind === "paystack_recover"
              ? "Checkout link recovery unavailable. No new provider attempt or payment is inferred."
              : "Provider evidence outcome unknown. Read owned status explicitly; never initialize again, submit a code or create a replacement.",
          );
          return;
        }
        if (reply.state === "denied") {
          setMessage(`Checkout denied (${reply.reason}). No payment or rollback is inferred.`);
          return;
        }
        if (!prior) throw new Error();
        setSelected({ ...prior, method: "paystack", providerState: reply.providerState });
        setPolicyVersion(prior.policyVersion);
        setRead(true);
        const visibleCheckout =
          reply.providerState === "checkout_ready" ? reply : { ...reply, checkoutUrl: null };
        setCheckout(visibleCheckout);
        const lifetime = visibleCheckout.checkoutUrl
          ? Math.min(300000, Date.parse(prior.dueAt) - Date.now())
          : 300000;
        if (lifetime <= 0) {
          clearPresentation();
          setMessage(
            "Checkout display expired. Read owned status explicitly; do not initialize again.",
          );
          return;
        }
        expiresAt.current = Date.now() + lifetime;
        expiry.current = setTimeout(clear, lifetime);
        if (region.current) region.current.hidden = false;
        setMessage(
          reply.providerState === "verified_transfer"
            ? "Provider transfer evidence retained. No reviewed subscription period is activated by checkout."
            : reply.providerState === "checkout_ready"
              ? "One checkout link acknowledged. Opening it is an explicit third-party action, not payment confirmation."
              : "A one-shot attempt is retained without a checkout acknowledgement. Never initialize again; only independent verification may recover transfer evidence.",
        );
        return;
      }
      const reply = validatePaymentReply(response.status, response.body, command);
      if (reply.state === "unknown") {
        setRefreshing(false);
        if (attemptedMutation.current) {
          uncertain.current = true;
          setLocked(true);
        }
        setMessage(
          attemptedMutation.current
            ? "Change unknown. Do not repeat it, resend the code or create a replacement obligation."
            : "Read unavailable. No records or absence can be inferred.",
        );
        return;
      }
      if (reply.state === "denied") {
        setRefreshing(false);
        setMessage(
          `Request denied (${reply.reason}). No obligation, payment or absence is inferred.`,
        );
        return;
      }
      if (reply.state === "receipt_preference") {
        if (!prior || command.kind !== "payment_receipt_preference") throw new Error();
        // This minimal receipt proves the choice only, not a fresh payment/provider snapshot.
        setMessage(
          `Receipt choice ${reply.preference.delivery} recorded at version ${reply.preference.version}. Read the owned agreement again before any other change. Original policy and already queued mail are unchanged.`,
        );
        return;
      }
      if (reply.state === "reminder_preference") {
        if (!priorReminder || command.kind !== "payment_reminder_preference") throw new Error();
        attemptedMutation.current = false;
        const lifetime = Math.min(300000, snapshotDeadline - Date.now());
        if (lifetime <= 0) {
          setMessage(
            "Reminder choice acknowledged, but its presentation expired. Read the reminder explicitly again; do not repeat the change.",
          );
          return;
        }
        // A choice receipt is not a fresh agreement, period, recipient or attempt snapshot.
        setReminderChoice(reply);
        setRead(true);
        expiresAt.current = Date.now() + lifetime;
        expiry.current = setTimeout(clear, lifetime);
        if (region.current) region.current.hidden = false;
        setMessage(
          "Separate reminder choice acknowledged. Read the reminder explicitly before another choice; receipts and renewal agreements are unchanged.",
        );
        return;
      }
      if (reply.state === "reminder") {
        if (command.kind !== "payment_reminder_read") throw new Error();
        if (
          prior?.reference === reply.record.reference &&
          prior.subscription &&
          (Date.parse(reply.record.periodStartsAt) !== Date.parse(prior.subscription.startsAt) ||
            Date.parse(reply.record.periodEndsAt) !== Date.parse(prior.subscription.endsAt) ||
            reply.record.timezone !== prior.timezone)
        )
          throw new Error();
        setReminder(reply.record);
        setRead(true);
        expiresAt.current = Date.now() + 300000;
        expiry.current = setTimeout(clear, 300000);
        if (region.current) region.current.hidden = false;
        setMessage(
          "Owned reminder-only snapshot read. This does not refresh a payment record, grant current eligibility or authorize email, payment or renewal.",
        );
        return;
      }
      if (
        reply.state === "committed" &&
        ["payment_submit", "payment_cancel", "payment_expire"].includes(command.kind) &&
        prior &&
        JSON.stringify({ ...reply.record, version: prior.version, status: prior.status }) !==
          JSON.stringify(prior)
      )
        throw new Error();
      const lifetime = statusRefresh
        ? Math.min(300000, refreshDeadline.current - Date.now())
        : 300000;
      if (lifetime <= 0) {
        clear();
        return;
      }
      expiresAt.current = Date.now() + lifetime;
      expiry.current = setTimeout(clear, lifetime);
      if (reply.state === "payments") {
        setRecords(reply.records);
        setNext(reply.next);
        setPolicyVersion(reply.policyVersion);
      } else if (reply.state === "payment") {
        setSelected(reply.record);
        setPolicyVersion(reply.policyVersion);
        if (reply.record === null && command.kind === "payment_read")
          setAbsentPaymentReference(command.reference);
      } else {
        setSelected(reply.record);
        setPolicyVersion(reply.record.policyVersion);
      }
      setRead(true);
      setRefreshAvailable(
        command.kind === "payment_read" &&
          command.reference === reference &&
          command.after === null,
      );
      if (reply.state === "payment" || reply.state === "payments")
        setAvailability({
          agreementEnabled: reply.agreementEnabled,
          renewalEnabled: reply.renewalEnabled,
        });
      if (region.current) region.current.hidden = false;
      setMessage(
        reply.state === "committed"
          ? command.kind === "payment_cancel" || command.kind === "payment_expire"
            ? "Untouched instructions closed. This does not prove no money arrived, refund a transfer or authorize another payment. Report any transfer for reconciliation."
            : command.kind === "payment_renew"
              ? "One new current-plan renewal agreement recorded. No charge, period activation or recurring authorization occurred."
              : "Native change acknowledged. An obligation or submitted code is NOT a confirmed payment or active subscription."
          : "Owned bounded display read. Recheck before any change; no confirmation or entitlement is implied.",
      );
    } catch {
      if (own === generation.current) {
        setRefreshing(false);
        clearPresentation();
        if (attemptedMutation.current) {
          uncertain.current = true;
          setLocked(true);
        }
        setMessage(
          attemptedMutation.current
            ? "Change outcome unknown. Cancellation is not rollback. Do not repeat."
            : "Read unavailable. No records or absence can be inferred.",
        );
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        attemptedMutation.current = false;
        setBusy(false);
      }
    }
  }
  const refreshStatus = useEffectEvent(() => {
    if (!refreshing || pending.current || document.visibilityState !== "visible") return;
    void perform({ kind: "payment_read", reference, after: null }, true);
  });
  useEffect(() => {
    if (!refreshing || busy || !read) return;
    const timer = setTimeout(() => refreshStatus(), 30000);
    return () => clearTimeout(timer);
  }, [refreshing, busy, read]);
  function startStatusRefresh() {
    if (
      !enabled ||
      plan ||
      !read ||
      !availability ||
      !refreshAvailable ||
      pending.current ||
      document.visibilityState !== "visible" ||
      expiresAt.current <= Date.now()
    )
      return;
    refreshDeadline.current = expiresAt.current;
    setRefreshing(true);
  }
  function create() {
    if (
      !plan ||
      !policyVersion ||
      !availability?.agreementEnabled ||
      !window.confirm(
        "Create one owned subscription obligation from the exact current plan and reviewed policy? Method selection is separate; this does not confirm payment or activate a period.",
      )
    )
      return;
    void perform({
      kind: "payment_create",
      requestId: crypto.randomUUID(),
      planId: plan.id,
      planVersion: plan.version,
      policyVersion,
    });
  }
  function closeObligation(kind: "payment_cancel" | "payment_expire") {
    if (
      !selected ||
      selected.status !== "pending" ||
      selected.method !== "mpesa_till" ||
      selected.version !== 1 ||
      !window.confirm(
        "Close only these untouched payment instructions? If you sent money, do not use this action: report the transfer for reconciliation. Closure is not a refund or proof of no payment.",
      )
    )
      return;
    void perform({
      kind,
      requestId: crypto.randomUUID(),
      reference: selected.reference,
      version: 1,
    });
  }
  function renew() {
    if (
      !selected ||
      !plan ||
      !policyVersion ||
      !availability?.renewalEnabled ||
      !window.confirm(
        "Create one new agreement using the CURRENT displayed plan price and terms after the prior reviewed period ends? This never extends the old period, charges money or enables recurring billing.",
      )
    )
      return;
    void perform({
      kind: "payment_renew",
      requestId: crypto.randomUUID(),
      reference: selected.reference,
      version: 3,
      planId: plan.id,
      planVersion: plan.version,
      policyVersion,
    });
  }
  function chooseReceipt(delivery: "account_only" | "verified_email") {
    if (
      !selected ||
      !["pending", "submitted"].includes(selected.status) ||
      selected.receiptPreference.version >= 100 ||
      selected.receiptPreference.delivery === delivery ||
      (delivery === "verified_email" && selected.receiptDelivery !== "verified_email") ||
      !window.confirm(
        "Record this receipt choice only for the selected owned agreement, before reconciliation? Original policy is retained. This cannot change queued mail, redirect a recipient, send or resend an email, or apply to future renewal agreements.",
      )
    )
      return;
    void perform({
      kind: "payment_receipt_preference",
      requestId: crypto.randomUUID(),
      reference: selected.reference,
      version: selected.receiptPreference.version,
      delivery,
    });
  }
  function chooseReminder(delivery: "account_only" | "verified_email") {
    if (
      !reminderEnabled ||
      !reminder ||
      pending.current ||
      uncertain.current ||
      expiresAt.current <= Date.now() ||
      reminder.preference.version >= 100 ||
      reminder.preference.delivery === delivery ||
      (delivery === "verified_email" &&
        (!reminder.emailChoiceAvailable ||
          reminder.preference.version >= 99 ||
          reminder.attempt !== null ||
          Date.parse(reminder.expiresAt) <= Date.now())) ||
      !window.confirm(
        delivery === "verified_email"
          ? "Choose one period-ended reminder to your currently verified account email for this agreement? This is separate from receipts and marketing, expires seven UTC days after the recorded period ends and does not carry into renewal. No charge or renewal occurs. Withdrawal before dispatch release blocks sending; release cannot be recalled."
          : "Withdraw this agreement's separate email reminder choice and use account-only reminders? Withdrawal before dispatch release blocks sending; an email already released cannot be recalled. Receipts and future renewal choices are unchanged.",
      )
    )
      return;
    void perform({
      kind: "payment_reminder_preference",
      requestId: crypto.randomUUID(),
      reference: reminder.reference,
      version: reminder.preference.version,
      delivery,
    });
  }
  function initialize() {
    if (
      !checkoutEnabled ||
      !googlePayEnabled ||
      !selected ||
      !selected.allowedMethods.paystack ||
      selected.status !== "pending" ||
      selected.method !== "mpesa_till" ||
      selected.version !== 1 ||
      !window.confirm(
        "Continue to Paystack's secure Google Pay/card checkout for this payment? Approve the payment there. Do not also pay the Till or create another checkout while the result is uncertain.",
      )
    )
      return;
    void perform({
      kind: "paystack_initialize",
      requestId: crypto.randomUUID(),
      reference: selected.reference,
      version: 1,
    });
  }
  function recover(kind: "paystack_recover" | "paystack_verify") {
    if (
      !selected ||
      selected.status !== "pending" ||
      selected.method !== "paystack" ||
      selected.version !== 1 ||
      !window.confirm(
        kind === "paystack_recover"
          ? "Read only the retained unexpired checkout link? This never initializes another transaction or proves payment."
          : "Independently verify this exact retained provider attempt? This sends only a read-only provider request and retains matched evidence. It never charges, initializes or activates a subscription period.",
      )
    )
      return;
    void perform({
      kind,
      requestId: crypto.randomUUID(),
      reference: selected.reference,
      version: 1,
    });
  }
  function openCheckout(event: MouseEvent<HTMLAnchorElement>) {
    if (
      !checkoutEnabled ||
      pending.current ||
      uncertain.current ||
      expiresAt.current <= Date.now() ||
      document.visibilityState !== "visible" ||
      !checkout?.checkoutUrl ||
      checkout.providerState !== "checkout_ready" ||
      checkout.reference !== selected?.reference ||
      !selected ||
      Date.parse(selected.dueAt) <= Date.now()
    ) {
      event.preventDefault();
      clear();
      return;
    }
    const destination = checkout.checkoutUrl;
    event.preventDefault();
    clear();
    const navigation = document.createElement("a");
    navigation.href = destination;
    navigation.rel = "noreferrer noopener";
    navigation.referrerPolicy = "no-referrer";
    navigation.click();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (
      !selected ||
      !selected.allowedMethods.manual ||
      selected.method !== "mpesa_till" ||
      selected.status !== "pending"
    )
      return;
    const value = (code.current?.value ?? "").trim().toUpperCase();
    if (code.current) code.current.value = "";
    if (!/^[A-Z0-9]{10}$/.test(value)) {
      setMessage("Enter the ten-character transaction code under the reviewed method contract.");
      return;
    }
    if (
      !window.confirm(
        "Permanently reserve this transaction code for this exact still-open agreement? Reporting after due does not extend its transfer window or authorize late activation. Submission is not payment confirmation or a refund; do not reuse the code or send another transfer.",
      )
    )
      return;
    void perform({
      kind: "payment_submit",
      requestId: crypto.randomUUID(),
      reference: selected.reference,
      version: 1,
      code: value,
    });
  }
  return (
    <section id="owned-payments" aria-label="Owned subscription obligations">
      <h2>Owned subscription obligations</h2>
      <p>
        Live financial activation, staff reconciliation and subscription periods remain unavailable
        until their complete source, genuine policy and reviews are in place. Do not send live money
        based on this unverified source.
      </p>
      {!enabled && (
        <p>Payment configuration unavailable. No Auth/backend/ledger request can be made.</p>
      )}
      {!checkoutEnabled && (
        <p>
          Checkout has separate unavailable prerequisites. No provider attempt can be requested
          here.
        </p>
      )}
      {!reminderEnabled && (
        <p>
          Period reminder configuration unavailable. Reminder choices require their separate
          reviews.
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() => void perform({ kind: "payment_read", reference, after: null })}
        >
          Read owned obligations explicitly
        </button>
        {(reference || renewalReference) && (
          <button
            type="button"
            disabled={!enabled || !reminderEnabled || busy}
            onClick={() => {
              const selector = reference ?? renewalReference;
              if (selector) void perform({ kind: "payment_reminder_read", reference: selector });
            }}
          >
            Read owned period reminder explicitly
          </button>
        )}
        <button type="button" onClick={clear}>
          Clear private presentation
        </button>
      </div>
      <p role="status">{message}</p>
      {!plan && (
        <div className="button-row">
          <button
            type="button"
            disabled={!enabled || busy || !read || !availability || !refreshAvailable || refreshing}
            onClick={startStatusRefresh}
          >
            Refresh this payment view every 30 seconds
          </button>
          <button
            type="button"
            disabled={!refreshing}
            onClick={() => {
              if (pending.current) clear();
              else {
                refreshDeadline.current = 0;
                setRefreshing(false);
              }
            }}
          >
            Stop status refresh
          </button>
          <p role="status">
            {refreshing
              ? "Status refresh is on until this view expires. It stops when you leave, start another operation or a read fails."
              : "Status refresh is off. Start it after reading the first account page or an owned payment."}
          </p>
        </div>
      )}
      <div ref={region} hidden={!read}>
        {availability && !availability.agreementEnabled && (
          <p>
            No current reviewed publication authorizes new agreements. Retained owned records and
            their agreed method choices remain separately readable.
          </p>
        )}
        {plan && !renewalReference && (
          <button
            type="button"
            disabled={busy || locked || !policyVersion || !availability?.agreementEnabled}
            onClick={create}
          >
            Create exact-plan obligation — not pay
          </button>
        )}
        {plan && renewalReference && (
          <>
            <p>
              Renewal requires an explicit owned prior-period read and a new agreement to the
              current public plan shown above. The selector alone grants no access.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void perform({ kind: "payment_read", reference: renewalReference, after: null })
              }
            >
              Read owned prior period for renewal
            </button>
            <button
              type="button"
              disabled={
                busy ||
                locked ||
                !availability?.renewalEnabled ||
                !selected ||
                selected.reference !== renewalReference ||
                selected.status !== "confirmed" ||
                selected.planId !== plan.id ||
                !selected.subscription ||
                Date.parse(selected.subscription.endsAt) > presentationTime
              }
              onClick={renew}
            >
              Create current-plan renewal agreement — no automatic charge
            </button>
          </>
        )}
        {records.map((row) => (
          <div key={row.reference}>
            <p>
              <a href={`/pay/${row.reference}`}>
                {row.planName} — {formatPlanAmount(row.amountMinor)} — {row.status}
              </a>
            </p>
            {row.status === "confirmed" && row.subscription && (
              <button
                type="button"
                disabled={!reminderEnabled || busy}
                onClick={() =>
                  void perform({ kind: "payment_reminder_read", reference: row.reference })
                }
              >
                Read period reminder for {row.planName}
              </button>
            )}
          </div>
        ))}
        {next && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void perform({ kind: "payment_read", reference: null, after: next })}
          >
            Read next owned page
          </button>
        )}
        {selected && (
          <article>
            <h3>{selected.planName}</h3>
            <p>
              {selected.reference} · version {selected.version} · {selected.status}
            </p>
            <p>
              {formatPlanAmount(selected.amountMinor)} · {selected.method} · {selected.timezone}
            </p>
            <p>Due: {selected.dueAt}. Passing the due time does not record a terminal expiry.</p>
            <p>
              Terms {selected.termsVersion}: {selected.termsSummary}
            </p>
            {selected.method === "mpesa_till" ? (
              selected.allowedMethods.manual ? (
                <p>
                  M-Pesa Buy Goods Till: {selected.tillNumber}. {selected.instructions}
                </p>
              ) : (
                <p>
                  No manual transfer is authorized by this agreement. The retained instructions do
                  not enable a payment method.
                </p>
              )
            ) : (
              <p>
                Paystack selected: {selected.providerState}. The original manual instructions remain
                stored, but manual submission is unavailable for this obligation. Do not send a
                second transfer.
              </p>
            )}
            <p>Period policy: {selected.periodPolicy}</p>
            <p>Refund policy: {selected.refundPolicy}</p>
            <p>Late-transfer policy: {selected.lateTransferPolicy}</p>
            <p>
              Notice policy: {selected.noticePreferencePolicy} · original policy choice:{" "}
              {selected.receiptDelivery} · current agreement receipt choice:{" "}
              {selected.receiptPreference.delivery} (version {selected.receiptPreference.version}).
            </p>
            {["pending", "submitted"].includes(selected.status) &&
              selected.receiptPreference.version < 100 && (
                <div className="button-row">
                  <button
                    type="button"
                    disabled={
                      busy || locked || selected.receiptPreference.delivery === "account_only"
                    }
                    onClick={() => chooseReceipt("account_only")}
                  >
                    Use account-only receipt for this agreement
                  </button>
                  {selected.receiptDelivery === "verified_email" && (
                    <button
                      type="button"
                      disabled={
                        busy || locked || selected.receiptPreference.delivery === "verified_email"
                      }
                      onClick={() => chooseReceipt("verified_email")}
                    >
                      Use verified-account email receipt for this agreement
                    </button>
                  )}
                </div>
              )}
            <p>
              Receipt choices are separate from marketing consent and apply only before
              reconciliation queues the receipt. No arbitrary recipient, sending or resend is
              authorized; renewals retain their own new policy choice.
            </p>
            {selected.status === "pending" && selected.method === "mpesa_till" && (
              <>
                <button
                  type="button"
                  disabled={
                    !checkoutEnabled ||
                    !googlePayEnabled ||
                    !selected.allowedMethods.paystack ||
                    busy ||
                    locked ||
                    Date.parse(selected.dueAt) <= presentationTime
                  }
                  onClick={initialize}
                >
                  Continue to Google Pay or card checkout
                </button>
                {checkoutEnabled && googlePayEnabled && selected.allowedMethods.paystack && (
                  <p>
                    Choose an eligible saved card and approve payment in Google Pay on
                    Paystack&apos;s secure checkout. Visa or Mastercard card entry is also available
                    there. Google Pay availability depends on your browser and card; opening
                    checkout does not confirm payment.
                  </p>
                )}
                {selected.allowedMethods.paystack && (!checkoutEnabled || !googlePayEnabled) && (
                  <p>
                    Google Pay/card checkout setup is unavailable. An existing checkout can still be
                    read or verified when its recovery service is configured.
                  </p>
                )}
                {selected.allowedMethods.manual && (
                  <form onSubmit={submit}>
                    <label>
                      Private manual transaction code
                      <input
                        ref={code}
                        required
                        maxLength={10}
                        autoComplete="off"
                        disabled={busy || locked}
                      />
                    </label>
                    <button type="submit" disabled={busy || locked}>
                      Report code — not confirm payment
                    </button>
                  </form>
                )}
                {selected.allowedMethods.manual && (
                  <p>
                    Already paid before or after due? Report the code while this agreement remains
                    open. Reporting does not verify a transfer, extend the original payment window
                    or grant late activation/refund permission. Actual account evidence and the
                    original policy govern reconciliation; do not send another transfer or close
                    instructions for which money was sent.
                  </p>
                )}
                <p>
                  Only if no money was sent and no code or provider attempt exists: close these
                  instructions explicitly. Passing the due time alone does not record expiry.
                </p>
                <button
                  type="button"
                  disabled={busy || locked}
                  onClick={() =>
                    closeObligation(
                      Date.parse(selected.dueAt) <= Date.now()
                        ? "payment_expire"
                        : "payment_cancel",
                    )
                  }
                >
                  Close untouched instructions — not refund
                </button>
              </>
            )}
            {selected.status === "pending" && selected.method === "paystack" && (
              <div className="button-row">
                <button
                  type="button"
                  disabled={
                    !checkoutEnabled ||
                    busy ||
                    locked ||
                    selected.providerState !== "checkout_ready" ||
                    Date.parse(selected.dueAt) <= presentationTime
                  }
                  onClick={() => recover("paystack_recover")}
                >
                  Read retained checkout link — no initialization
                </button>
                <button
                  type="button"
                  disabled={
                    !checkoutEnabled ||
                    busy ||
                    locked ||
                    selected.providerState === "verified_transfer"
                  }
                  onClick={() => recover("paystack_verify")}
                >
                  Verify retained transfer — not activate
                </button>
              </div>
            )}
            {selected.method === "paystack" && selected.providerState === "attempted_unknown" && (
              <p>
                Attempt retained without an initialization acknowledgement. A fresh read is not
                authority to initialize again. Explicit independent verification may retain a
                successful transfer; unavailable or nonsuccess evidence is not proof that no money
                arrived.
              </p>
            )}
            {selected.method === "paystack" && selected.providerState === "verified_transfer" && (
              <p>
                Independent provider transfer evidence retained. Checkout does not record payment
                reconciliation or a subscription period. Do not make another transfer.
              </p>
            )}
            {checkout?.checkoutUrl &&
              checkout.providerState === "checkout_ready" &&
              checkout.reference === selected.reference && (
                <p>
                  <a
                    ref={checkoutLink}
                    href={checkout.checkoutUrl}
                    rel="noreferrer noopener"
                    referrerPolicy="no-referrer"
                    onClick={openCheckout}
                  >
                    Open acknowledged third-party Paystack checkout
                  </a>{" "}
                  The link is cleared on opening, hiding, expiry or another request. Provider
                  navigation is not financial proof.
                </p>
              )}
            {selected.method === "paystack" &&
              selected.providerState === "checkout_ready" &&
              !checkout && (
                <p>
                  Use the explicit retained-link read above while the obligation is unexpired. It
                  never creates or initializes a replacement transaction.
                </p>
              )}
            {selected.status === "confirmed" && selected.subscription && (
              <>
                <p>
                  Payment confirmation recorded. Reviewed period: {selected.subscription.startsAt}{" "}
                  to {selected.subscription.endsAt}. This is not proof of current service
                  eligibility, attendance, enrollment or delivered email.
                </p>
                <button
                  type="button"
                  disabled={!reminderEnabled || busy}
                  onClick={() =>
                    void perform({ kind: "payment_reminder_read", reference: selected.reference })
                  }
                >
                  Read separate period reminder
                </button>
                <p>
                  {Date.parse(selected.subscription.endsAt) <= presentationTime
                    ? "The recorded period has ended. No renewal or charge occurs automatically."
                    : "The recorded period has not ended. No renewal agreement can be created yet."}
                </p>
                <a href={`/academy/plans/${selected.planId}?renew=${selected.reference}`}>
                  Review current published plan before an explicit renewal
                </a>
              </>
            )}
            {(selected.status === "cancelled" || selected.status === "expired") && (
              <p>
                Untouched instructions closed. No transfer absence or refund is established; any
                money sent still requires independent reconciliation. Evidence remains retained.
              </p>
            )}
            {selected.resolution && (
              <p>
                Separate manual transfer resolution: {selected.resolution.state} ·{" "}
                {formatPlanAmount(selected.resolution.amountMinor)} · paid{" "}
                {selected.resolution.paidAt}
                {selected.resolution.refundedAt
                  ? ` · actual refund recorded ${selected.resolution.refundedAt}`
                  : ""}
                . Original agreement status is retained. Authorization does not send money; refund
                completion records separately reviewed operator account evidence, not a provider
                guarantee. No activation, automatic retry or new transfer is authorized.
              </p>
            )}
            {selected.completedRefund && (
              <p>
                Completed refund recorded: {formatPlanAmount(selected.completedRefund.amountMinor)}.
                Returned{" "}
                <time dateTime={selected.completedRefund.refundedAt}>
                  {selected.completedRefund.refundedAt}
                </time>
                . The original paid record and service period remain in the history.
              </p>
            )}
            {selected.status === "rejected" && (
              <p>
                Reconciliation rejected. The transaction code stays permanently reserved; rejection
                is not a refund or authority to repeat the transfer.
              </p>
            )}
            {selected.status === "submitted" && (
              <p>
                Code reserved. Actual Till comparison, payment confirmation, delivery and
                subscription activation are not recorded by this operation.
              </p>
            )}
          </article>
        )}
        {reminder && (
          <article aria-label="Owned period reminder">
            <h3>Separate period reminder</h3>
            <p>Agreement reference: {reminder.reference}</p>
            <dl>
              <dt>Recorded period starts (UTC)</dt>
              <dd>
                <time dateTime={reminder.periodStartsAt}>
                  {new Date(reminder.periodStartsAt).toISOString()}
                </time>
              </dd>
              <dt>Recorded period ends (UTC)</dt>
              <dd>
                <time dateTime={reminder.periodEndsAt}>
                  {new Date(reminder.periodEndsAt).toISOString()}
                </time>
              </dd>
              <dt>Reviewed business timezone</dt>
              <dd>{reminder.timezone}</dd>
              <dt>Email window closes (UTC)</dt>
              <dd>
                <time dateTime={reminder.expiresAt}>
                  {new Date(reminder.expiresAt).toISOString()}
                </time>{" "}
                — seven UTC days after the recorded period ends
              </dd>
              <dt>Reminder choice</dt>
              <dd>
                {reminder.preference.delivery === "account_only"
                  ? "Account only"
                  : "Verified account email"}{" "}
                · version {reminder.preference.version}
              </dd>
              <dt>Email opt-in availability at this read</dt>
              <dd>
                {reminder.emailChoiceAvailable &&
                reminder.preference.version < 99 &&
                !reminder.attempt &&
                Date.parse(reminder.expiresAt) > presentationTime
                  ? "Available, subject to a fresh server check"
                  : "Unavailable"}
              </dd>
              <dt>Retained attempt</dt>
              <dd>
                {reminder.attempt ? (
                  <>
                    {reminder.attempt.state} · attempted{" "}
                    <time dateTime={reminder.attempt.attemptedAt}>
                      {reminder.attempt.attemptedAt}
                    </time>
                  </>
                ) : (
                  "No attempt recorded at this read"
                )}
              </dd>
            </dl>
            <p>
              Account-only is the default. Email reminders need a separate explicit choice for this
              agreement and never carry into renewal. Opt-in requires the sending window, current
              eligibility, accepted terms and your current verified account email. Receipt and
              marketing choices are separate.
            </p>
            <div className="button-row">
              <button
                type="button"
                disabled={
                  !reminderEnabled ||
                  busy ||
                  locked ||
                  reminder.preference.version >= 100 ||
                  reminder.preference.delivery === "account_only"
                }
                onClick={() => chooseReminder("account_only")}
              >
                Withdraw email reminder — use account only
              </button>
              <button
                type="button"
                disabled={
                  !reminderEnabled ||
                  busy ||
                  locked ||
                  reminder.preference.delivery === "verified_email" ||
                  reminder.preference.version >= 99 ||
                  !reminder.emailChoiceAvailable ||
                  reminder.attempt !== null ||
                  Date.parse(reminder.expiresAt) <= presentationTime
                }
                onClick={() => chooseReminder("verified_email")}
              >
                Choose one verified-account email reminder
              </button>
            </div>
            {reminder.preference.version >= 99 && (
              <p>
                The final choice is reserved for withdrawal. Version 100 stays account-only
                permanently.
              </p>
            )}
            <p>
              Withdrawal remains available after the sending window or eligibility changes when your
              fresh owned choice allows it. Withdrawal before dispatch release blocks sending; a
              released email cannot be recalled. An unknown attempt is consumed and must never be
              resent. Provider acceptance does not prove inbox delivery. A reminder never charges,
              renews or activates a period.
            </p>
            <button
              type="button"
              disabled={!reminderEnabled || busy}
              onClick={() =>
                void perform({ kind: "payment_reminder_read", reference: reminder.reference })
              }
            >
              Read this reminder again explicitly
            </button>
          </article>
        )}
        {reminderChoice && (
          <article aria-label="Acknowledged reminder choice">
            <h3>Reminder choice recorded</h3>
            <p>
              Agreement reference: {reminderChoice.reference} ·{" "}
              {reminderChoice.preference.delivery === "account_only"
                ? "Account only"
                : "Verified account email"}{" "}
              · version {reminderChoice.preference.version}
            </p>
            <p>
              This acknowledgement records only your choice. Read the reminder again for current
              period, availability and attempt evidence before another change.
            </p>
            <button
              type="button"
              disabled={!reminderEnabled || busy}
              onClick={() =>
                void perform({ kind: "payment_reminder_read", reference: reminderChoice.reference })
              }
            >
              Read reminder after recorded choice
            </button>
          </article>
        )}
        {absentPaymentReference && (
          <p>
            No owned record was returned for this selector. This is not a public lookup or proof
            about another account.
          </p>
        )}
      </div>
    </section>
  );
}
