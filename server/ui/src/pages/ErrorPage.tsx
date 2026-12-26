import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Message } from "@/layout/Message";
import { WithOperationId, useErrorText } from "@/layout/errorText";

export function ErrorPage({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation();
  const { title, description, operationId } = useErrorText()(error);
  return (
    <Message
      title={title}
      description={<WithOperationId operationId={operationId}>{description}</WithOperationId>}
    >
      <Button onClick={onRetry}>{t("actions.retry")}</Button>
    </Message>
  );
}
