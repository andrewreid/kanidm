import { useTranslation } from "react-i18next";
import { ApiError, InvalidResponseError, ServerUnreachableError } from "@/api/request";
import { Button } from "@/components/ui/button";
import { Page } from "@/layout/Page";

export function ErrorPage({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation();

  let title = t("errors.title");
  let description = t("errors.unexpected");
  let operationId: string | null = null;
  if (error instanceof ServerUnreachableError) {
    title = t("unreachable.title");
    description = t("unreachable.description");
  } else if (error instanceof ApiError) {
    description = t("errors.server", { status: error.status });
    ({ operationId } = error);
  } else if (error instanceof InvalidResponseError) {
    description = t("errors.invalidResponse");
    ({ operationId } = error);
  }

  return (
    <Page title={title}>
      <p>{description}</p>
      {operationId && (
        <p className="text-sm break-all text-muted-foreground">
          {t("errors.operationId", { id: operationId })}
        </p>
      )}
      <Button className="self-start" onClick={onRetry}>
        {t("actions.retry")}
      </Button>
    </Page>
  );
}
