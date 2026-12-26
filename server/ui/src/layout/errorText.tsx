import { useTranslation } from "react-i18next";
import { ApiError, InvalidResponseError, ServerUnreachableError } from "@/api/request";

/** What to tell the user about an error of a request or of a page. */
export function useErrorText(): (error: unknown) => {
  title: string;
  description: string;
  operationId: string | null;
} {
  const { t } = useTranslation();
  return (error) => {
    if (error instanceof ServerUnreachableError) {
      return {
        title: t("unreachable.title"),
        description: t("unreachable.description"),
        operationId: null,
      };
    }
    const title = t("errors.title");
    if (error instanceof ApiError) {
      const { operationId, status } = error;
      // Without an operation ID, the status is all that identifies the error.
      const description = operationId ? t("errors.server") : t("errors.status", { status });
      return { title, description, operationId };
    }
    if (error instanceof InvalidResponseError) {
      const { operationId } = error;
      return { title, description: t("errors.invalidResponse"), operationId };
    }
    return { title, description: t("errors.unexpected"), operationId: null };
  };
}

/** Text that ends with the operation ID, if there is one. */
export function WithOperationId({
  children,
  operationId,
  report,
}: {
  children: string;
  operationId: string | null;
  /** Says what to do with the operation ID. */
  report?: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p>
        {children} {operationId && (report ?? t("errors.report"))}
      </p>
      {operationId && <p className="font-mono text-sm wrap-anywhere">{operationId}</p>}
    </>
  );
}
