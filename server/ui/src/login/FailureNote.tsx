import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ServerUnreachableError } from "@/api/request";
import { Alert } from "@/components/ui/alert";
import { WithOperationId, useErrorText } from "@/layout/errorText";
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
  const errorText = useErrorText();
  const { failure, hasOtherMethods } = state;
  if (!failure || failure.kind === "unknownUsername") {
    return null;
  }

  let text: string;
  let operationId: string | null = null;
  if (failure.kind === "error" && !(failure.error instanceof ServerUnreachableError)) {
    ({ description: text, operationId } = errorText(failure.error));
  } else {
    text = describe(failure, purpose, hasOtherMethods, t);
  }
  return (
    <Alert id={NOTE_ID} className="rounded-md px-3.5 py-3">
      <WithOperationId operationId={operationId}>{text}</WithOperationId>
    </Alert>
  );
}

function describe(
  failure: Exclude<Failure, { kind: "unknownUsername" }>,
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
    case "error":
      return `${t("unreachable.title")}. ${t("unreachable.description")}`;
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
      return purpose === "unlock" ? t("unlock.credential") : t("login.denied");
    default:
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
