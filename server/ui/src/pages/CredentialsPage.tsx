import { useTranslation } from "react-i18next";
import { Page } from "@/layout/Page";

/** A placeholder for credential management. */
export function CredentialsPage() {
  const { t } = useTranslation();
  return (
    <Page title={t("credentials.title")}>
      <p>{t("credentials.description")}</p>
    </Page>
  );
}
