import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SITE_IMAGE } from "@/api/site";
import { siteQuery } from "@/session/queries";

export function SiteName() {
  const { t } = useTranslation();
  const { data: site } = useQuery(siteQuery);
  return (
    <span className="flex min-w-0 items-center gap-2 font-semibold">
      {site?.has_image && <img src={SITE_IMAGE} alt="" className="size-6 object-contain" />}
      <span className="truncate">{site?.display_name ?? t("app.name")}</span>
    </span>
  );
}
