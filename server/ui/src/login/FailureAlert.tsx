import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { WithOperationId, useErrorText } from "@/layout/errorText";
import type { DeniedReason, Failure, LoginOptions, LoginState } from "./LoginFlow";
import type { KeyFailure } from "./webauthn";

interface FieldErrors {
  username?: string;
  code?: string;
  password?: string;
}

/** The error of a field in the current step. `FailureAlert` shows every other failure. */
export function fieldErrors({ step, failure }: LoginState, t: TFunction): FieldErrors {
  if (step.name === "username" && failure?.kind === "unknownUsername") {
    return { username: t("login.unknownUsername") };
  }
  if (step.name === "form" && failure?.kind === "denied") {
    switch (failure.reason) {
      case "password":
        return { password: t("login.wrongPassword") };
      case "totp":
        return { code: t("login.wrongCode") };
      case "backupcode":
        return { code: t("login.wrongBackupCode") };
      default:
    }
  }
  return {};
}

interface Props {
  state: LoginState;
  purpose: LoginOptions["purpose"];
}

/** Why the last attempt failed, unless that is the error of a field. */
export function FailureAlert({ state, purpose }: Props) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const { failure } = state;
  if (!failure || Object.keys(fieldErrors(state, t)).length > 0) {
    return null;
  }

  if (failure.kind === "error") {
    const { title, description, operationId } = errorText(failure.error);
    return (
      <Alert>
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>
          <WithOperationId operationId={operationId}>{description}</WithOperationId>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert>
      <AlertTitle>
        {purpose === "signIn" ? t("login.failedTitle") : t("unlock.failedTitle")}
      </AlertTitle>
      <AlertDescription>{describe(failure, purpose, t)}</AlertDescription>
    </Alert>
  );
}

function describe(
  failure: Exclude<Failure, { kind: "error" }>,
  purpose: LoginOptions["purpose"],
  t: TFunction,
): string {
  switch (failure.kind) {
    case "denied":
      return describeDenied(failure.reason, purpose, t);
    case "key":
      return describeKey(failure.failure, t);
    case "unknownUsername":
      return t("login.unknownUsername");
    case "noMethod":
      return t("login.noMethod");
    case "interrupted":
      return t("login.interrupted");
    case "noEffect":
      return purpose === "signIn" ? t("login.noEffect") : t("unlock.noEffect");
  }
}

function describeDenied(
  reason: DeniedReason,
  purpose: LoginOptions["purpose"],
  t: TFunction,
): string {
  switch (reason) {
    case "password":
      return t("login.wrongPassword");
    case "totp":
      return t("login.wrongCode");
    case "backupcode":
      return t("login.wrongBackupCode");
    case "key":
      return t("login.wrongKey");
    case "locked":
      return t("login.locked");
    case "expired":
      return t("login.expired");
    case "noCredentials":
      return t("login.noCredentials");
    case "unsafePassword":
      return t("login.unsafePassword");
    case "policy":
      return t("login.policy");
    case "credential":
      return purpose === "signIn" ? t("login.denied") : t("unlock.credential");
    case "other":
      return t("login.denied");
  }
}

function describeKey(failure: KeyFailure, t: TFunction): string {
  switch (failure) {
    case "cancelled":
      return t("login.keyCancelled");
    case "timedOut":
      return t("login.keyTimedOut");
    case "unsupported":
      return t("login.keyUnsupported");
    case "keyFailed":
      return t("login.keyFailed");
  }
}
