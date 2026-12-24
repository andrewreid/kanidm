import { useTranslation } from "react-i18next";
import { Page } from "@/layout/Page";

/** A placeholder for the login page. */
export function SignedOutPage({ reason }: { reason: "anonymous" | "expired" }) {
  const { t } = useTranslation();
  const hasExpired = reason === "expired";
  return (
    <Page title={hasExpired ? t("signedOut.expiredTitle") : t("signedOut.title")}>
      <p>{hasExpired ? t("signedOut.expired") : t("signedOut.signedOut")}</p>
      <p className="text-muted-foreground">{t("signedOut.placeholder")}</p>
    </Page>
  );
}
