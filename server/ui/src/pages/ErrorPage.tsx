import { useTranslation } from "react-i18next";
import { ApiError, InvalidResponseError, ServerUnreachableError } from "@/api/request";
import { Button } from "@/components/ui/button";
import { Message } from "@/layout/Message";

export function ErrorPage({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation();

  let title = t("errors.title");
  let description = t("errors.unexpected");
  let operationId: string | null = null;
  if (error instanceof ServerUnreachableError) {
    title = t("unreachable.title");
    description = t("unreachable.description");
  } else if (error instanceof ApiError) {
    ({ operationId } = error);
    // Without an operation ID, the status is all that identifies the error.
    description = operationId ? t("errors.server") : t("errors.status", { status: error.status });
  } else if (error instanceof InvalidResponseError) {
    ({ operationId } = error);
    description = t("errors.invalidResponse");
  }

  return (
    <Message
      title={title}
      description={
        <>
          <p>
            {description} {operationId && t("errors.report")}
          </p>
          {operationId && <p className="font-mono text-sm wrap-anywhere">{operationId}</p>}
        </>
      }
    >
      <Button onClick={onRetry}>{t("actions.retry")}</Button>
    </Message>
  );
}
