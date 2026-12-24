import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SITE_IMAGE } from "@/api/site";
import logo from "@/assets/logo.svg";
import { siteQuery } from "@/session/queries";

/** The name and image of the site. Those of Kanidm take their place only once they are needed. */
export function useSite() {
  const { t } = useTranslation();
  const { data: site, isPending } = useQuery(siteQuery);
  if (isPending) {
    return { name: "", image: null };
  }
  return {
    name: site?.display_name ?? t("app.name"),
    image: site?.has_image ? SITE_IMAGE : logo,
  };
}

/** For the sidebar, beside the name of the site. */
export function SmallLogo() {
  const { image } = useSite();
  return (
    <span className="h-10 w-12 shrink-0 rounded-md bg-logo p-1">
      {image && <img src={image} alt="" className="size-full object-contain" />}
    </span>
  );
}

/** For pages without a session, where nothing else names the site. */
export function LargeLogo() {
  const { name, image } = useSite();
  if (image === SITE_IMAGE) {
    // Its shape and colours are unknown, so it needs a background and its own space.
    return (
      <img
        src={image}
        alt={name}
        className="mb-2 h-28 max-w-full rounded-xl bg-logo object-contain p-3"
      />
    );
  }
  // The bottom of the image is empty.
  return (
    <div className="-mb-8.5 size-37">
      {image && <img src={image} alt={name} className="size-full object-contain" />}
    </div>
  );
}
