import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ErrorNote, Note } from "@/layout/Note";
import type { Failure, LoginOptions, LoginState } from "./LoginFlow";

type Purpose = LoginOptions["purpose"];
type Denied = Extract<Failure, { kind: "denied" }>;
type Wrong = Extract<Failure, { kind: "wrong" }>;
type KeyProblem = Extract<Failure, { kind: "key" }>;

/** Describes the fields that the user has to fill in again. */
export const NOTE_ID = "login-failure";

/** Failures that end signing in, and so have a page of their own. */
export type BlockedReason = "expired" | "policy" | "unsafePassword";

export function blockedReason(failure: Failure | null): BlockedReason | null {
  if (failure?.kind !== "denied") {
    return null;
  }
  const { reason } = failure;
  return reason === "expired" || reason === "policy" || reason === "unsafePassword" ? reason : null;
}

/** What to tell the user if they can't solve a failure by trying again. */
export function blockedText(reason: BlockedReason, hasOtherMethods: boolean, t: TFunction) {
  switch (reason) {
    case "expired":
      return { title: t("login.expiredTitle"), description: t("login.expired") };
    case "policy":
      return {
        title: t("login.policyTitle"),
        description: hasOtherMethods ? t("login.policyOtherMethod") : t("login.policy"),
      };
    case "unsafePassword":
      return { title: t("login.unsafePasswordTitle"), description: t("login.unsafePassword") };
  }
}

/** Why the last attempt failed. The username has an error of its own instead. */
export function FailureNote({ state, purpose }: { state: LoginState; purpose: Purpose }) {
  const { t } = useTranslation();
  const { failure, hasOtherMethods } = state;
  if (!failure || failure.kind === "unknownUsername") {
    return null;
  }

  if (failure.kind === "error") {
    return <ErrorNote id={NOTE_ID} error={failure.error} />;
  }
  return (
    <Note id={NOTE_ID}>
      <p>{describe(failure, purpose, hasOtherMethods, t)}</p>
    </Note>
  );
}

function describe(
  failure: Exclude<Failure, { kind: "unknownUsername" | "error" }>,
  purpose: Purpose,
  hasOtherMethods: boolean,
  t: TFunction,
): string {
  const isUnlock = purpose === "unlock";
  switch (failure.kind) {
    case "wrong":
      return describeWrong(failure.first, t);
    case "key":
      return `${describeKey(failure, t)} ${nextStep(failure, purpose, hasOtherMethods, t)}`;
    case "denied":
      return describeDenied(failure, purpose, hasOtherMethods, t);
    case "noMethod":
      return t("login.noMethod");
    case "interrupted":
      return isUnlock ? t("unlock.interrupted") : t("login.interrupted");
    case "noEffect":
      return isUnlock ? t("unlock.noEffect") : t("login.noEffect");
  }
}

/** Do not say which credential it was. */
function describeWrong(first: Wrong["first"], t: TFunction): string {
  switch (first) {
    case "totp":
      return t("login.wrongCode");
    case "backupcode":
      return t("login.wrongBackupCode");
    case "securitykey":
      return t("login.wrongAfterSecurityKey");
    case "password":
      return t("login.wrongPassword");
  }
}

function describeDenied(
  failure: Denied,
  purpose: Purpose,
  hasOtherMethods: boolean,
  t: TFunction,
): string {
  const blocked = blockedReason(failure);
  if (blocked) {
    const { title, description } = blockedText(blocked, hasOtherMethods, t);
    return `${title}. ${description}`;
  }
  switch (failure.reason) {
    case "locked":
      return t("login.locked");
    case "noCredentials":
      return t("login.noCredentials");
    case "credential":
      return describeCredential(purpose, t);
    default:
      return t("login.denied");
  }
}

/** The credential of the session can't be used again. */
function describeCredential(purpose: Purpose, t: TFunction): string {
  switch (purpose) {
    case "unlock":
      return t("unlock.credential");
    case "verify":
      return t("login.verifyCredential");
    case "signIn":
      return t("login.denied");
  }
}

function describeKey({ key, reason }: KeyProblem, t: TFunction): string {
  const isPasskey = key === "passkey";
  switch (reason) {
    case "unused":
      return isPasskey ? t("login.passkeyUnused") : t("login.securityKeyUnused");
    case "unsupported":
      return isPasskey ? t("login.passkeyUnsupported") : t("login.securityKeyUnsupported");
    case "failed":
      return isPasskey ? t("login.passkeyFailed") : t("login.securityKeyFailed");
    case "rejected":
      return isPasskey ? t("login.passkeyRejected") : t("login.securityKeyRejected");
  }
}

function nextStep(
  { reason }: KeyProblem,
  purpose: Purpose,
  hasOtherMethods: boolean,
  t: TFunction,
): string {
  if (purpose === "unlock") {
    return t("unlock.stillLocked");
  }
  if (reason === "unsupported") {
    return hasOtherMethods ? t("login.changeMethodOrBrowser") : t("login.changeBrowser");
  }
  return hasOtherMethods ? t("login.retryOrChangeMethod") : t("login.retry");
}
