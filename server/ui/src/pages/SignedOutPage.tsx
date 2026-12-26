import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { Message } from "@/layout/Message";
import { loginSearch } from "@/login/returnTo";

export type SignedOutReason = "anonymous" | "expired" | "credentialsSaved";

/** Shown in place of a page when its session ends. */
export function SignedOutPage({ reason }: { reason: SignedOutReason }) {
  const { t } = useTranslation();
  const text = {
    anonymous: {
      title: t("signedOut.title"),
      description: t("signedOut.signedOut"),
      action: t("signedOut.signInAgain"),
    },
    expired: {
      title: t("signedOut.expiredTitle"),
      description: t("signedOut.expired"),
      action: t("actions.signIn"),
    },
    credentialsSaved: {
      title: t("reset.savedTitle"),
      description: t("signedOut.credentialsSaved"),
      action: t("actions.signIn"),
    },
  }[reason];
  return (
    <Message title={text.title} description={<p>{text.description}</p>}>
      <Link to="/login" search={loginSearch()} className={buttonVariants()}>
        {text.action}
      </Link>
    </Message>
  );
}
