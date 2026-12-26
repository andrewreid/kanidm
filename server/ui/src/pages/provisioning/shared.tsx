import { useTranslation } from "react-i18next";
import { ApiError, InvalidResponseError, ServerUnreachableError } from "@/api/request";
import { uuidPattern, type Source } from "@/api/scimOutbound";
import { Alert } from "@/components/ui/alert";

export const field =
  "block min-h-11 w-full rounded-md border border-input bg-card p-2 mt-1 font-mono text-sm";
export const uuidInput = {
  className: field,
  required: true,
  pattern: uuidPattern,
  autoComplete: "off",
};

export function Sources({ sources }: { sources: Source[] }) {
  const { t } = useTranslation();
  if (!sources.length) return t("scim.none");
  return (
    <ul>
      {sources.map((source) =>
        "Group" in source ? (
          <li key={source.Group}>{t("scim.group", { id: source.Group })}</li>
        ) : (
          <li key={source.Person}>{t("scim.person", { id: source.Person })}</li>
        ),
      )}
    </ul>
  );
}

export function Failure({ error, write = false }: { error: Error; write?: boolean }) {
  const { t } = useTranslation();
  let message = write ? t("scim.unknownOutcome") : t("errors.server");
  if (error instanceof ApiError) {
    switch (error.status) {
      case 400:
        message = t("scim.invalid");
        break;
      case 401:
        message = t("scim.unauthenticated");
        break;
      case 403:
        message = t("scim.denied");
        break;
      case 404:
        message = t("scim.unavailable");
        break;
      case 409:
        message = t("scim.stale");
        break;
    }
  } else if (!write && error instanceof InvalidResponseError) message = t("errors.invalidResponse");
  else if (!write && error instanceof ServerUnreachableError) message = t("unreachable.title");
  const operation =
    error instanceof ApiError || error instanceof InvalidResponseError ? error.operationId : null;
  return (
    <Alert>
      {message}
      {operation && (
        <p>
          {t("errors.report")} <code>{operation}</code>
        </p>
      )}
    </Alert>
  );
}

export function textField(data: FormData, name: string) {
  const value = data.get(name);
  if (typeof value !== "string") throw new Error();
  return value;
}
