import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";

/** Below a form. */
export function BackToSignIn() {
  const { t } = useTranslation();
  return (
    <Link
      to="/login"
      className={buttonVariants({ variant: "link", size: "inline", className: "self-center" })}
    >
      {t("actions.backToSignIn")}
    </Link>
  );
}
