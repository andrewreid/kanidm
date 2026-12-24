import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { siteQuery } from "@/session/queries";

let isFirstPage = true;

/**
 * The content of a page, with its title. After the first page, showing another moves the focus to
 * its title, so that keyboard and screen reader users continue from there.
 */
export function Page({ title, children }: { title: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  const site = useQuery(siteQuery).data?.display_name ?? t("app.name");

  useEffect(() => {
    if (!isFirstPage) {
      heading.current?.focus();
    }
    isFirstPage = false;
  }, []);

  useEffect(() => {
    document.title = t("app.documentTitle", { page: title, site });
  }, [t, title, site]);

  return (
    <div className="flex flex-col gap-4">
      <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold break-words outline-none">
        {title}
      </h1>
      {children}
    </div>
  );
}
