import type { ReactNode } from "react";
import { PageTitle } from "@/layout/PageTitle";

/** The title of a page about one or more entries. */
export function PageHeader({
  title,
  subtitle,
  badge,
  children,
}: {
  title: string;
  subtitle?: string | undefined;
  badge?: ReactNode;
  /** The buttons. */
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <PageTitle>{title}</PageTitle>
          {badge}
        </div>
        <p className="wrap-anywhere text-muted-foreground empty:hidden">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}
