import { useTranslation } from "react-i18next";
import { Card } from "@/components/Card";
import { Button } from "@/components/ui/button";
import { ErrorNote } from "./Note";

/** Shown below the heading of a page until its content is there. */
export function LoadingCard() {
  const { t } = useTranslation();
  return (
    <Card>
      <output className="text-muted-foreground">{t("app.loading")}</output>
    </Card>
  );
}

/** Shown below the heading of a page if its content could not be loaded. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <ErrorNote error={error} />
      <Button className="self-start" onClick={onRetry}>
        {t("actions.retry")}
      </Button>
    </>
  );
}
