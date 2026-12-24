import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { Message } from "@/layout/Message";

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <Message title={t("notFound.title")} description={<p>{t("notFound.description")}</p>}>
      <Link to="/" className={buttonVariants()}>
        {t("notFound.home")}
      </Link>
    </Message>
  );
}
