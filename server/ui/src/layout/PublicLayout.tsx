import type { ReactNode } from "react";
import { Layout } from "./Layout";
import { SiteName } from "./SiteName";
import { ThemeMenu } from "./ThemeMenu";

/** For pages that do not need a session. */
export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <Layout brand={<SiteName />} tools={<ThemeMenu />}>
      {children}
    </Layout>
  );
}
