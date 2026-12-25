import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { Message } from "@/layout/Message";
import { loginSearch } from "@/login/returnTo";

/** Shown in place of a page when its session ends. */
export function SignedOutPage({ reason }: { reason: "anonymous" | "expired" }) {
  const { t } = useTranslation();
  const hasExpired = reason === "expired";
  return (
    <Message
      title={hasExpired ? t("signedOut.expiredTitle") : t("signedOut.title")}
      description={<p>{hasExpired ? t("signedOut.expired") : t("signedOut.signedOut")}</p>}
    >
      <Link to="/login" search={loginSearch()} className={buttonVariants()}>
        {hasExpired ? t("actions.signIn") : t("signedOut.signInAgain")}
      </Link>
    </Message>
  );
}
