import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

interface Props {
  /** The start and end of the header. */
  brand: ReactNode;
  tools: ReactNode;
  /** Shown beside the content on wide screens. */
  sidebar?: ReactNode;
  children: ReactNode;
}

/** The regions of every page. */
export function Layout({ brand, tools, sidebar, children }: Props) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#content"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm ring-3 ring-ring focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        {t("app.skipToContent")}
      </a>
      <header className="flex h-14 items-center justify-between gap-4 border-b px-4">
        <div className="flex min-w-0 items-center gap-2">{brand}</div>
        <div className="flex items-center gap-1">{tools}</div>
      </header>
      <div className="flex flex-1">
        {sidebar && <div className="hidden w-56 shrink-0 border-r p-3 md:block">{sidebar}</div>}
        <main id="content" tabIndex={-1} className="min-w-0 flex-1 p-4 outline-none md:p-8">
          <div className="mx-auto flex max-w-3xl flex-col gap-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
