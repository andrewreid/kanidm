import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Page } from "@/layout/Page";

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <Page title={t("notFound.title")}>
      <p>{t("notFound.description")}</p>
      <Link to="/" className="self-start underline underline-offset-4">
        {t("notFound.home")}
      </Link>
    </Page>
  );
}
