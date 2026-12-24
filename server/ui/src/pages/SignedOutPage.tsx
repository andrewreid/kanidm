import { useTranslation } from "react-i18next";
import { Message } from "@/layout/Message";

/** A placeholder for the login page. */
export function SignedOutPage({ reason }: { reason: "anonymous" | "expired" }) {
  const { t } = useTranslation();
  const hasExpired = reason === "expired";
  return (
    <Message
      title={hasExpired ? t("signedOut.expiredTitle") : t("signedOut.title")}
      description={
        <>
          <p>{hasExpired ? t("signedOut.expired") : t("signedOut.signedOut")}</p>
          <p>{t("signedOut.placeholder")}</p>
        </>
      }
    />
  );
}
