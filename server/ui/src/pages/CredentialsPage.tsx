import { useTranslation } from "react-i18next";
import { Card } from "@/components/Card";
import { PageTitle } from "@/layout/PageTitle";

/** A placeholder for credential management. */
export function CredentialsPage() {
  const { t } = useTranslation();
  return (
    <>
      <PageTitle>{t("credentials.title")}</PageTitle>
      <Card>
        <p className="text-muted-foreground">{t("credentials.placeholder")}</p>
      </Card>
    </>
  );
}
