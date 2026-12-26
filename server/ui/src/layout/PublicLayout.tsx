import type { ReactNode } from "react";
import { Rosette } from "./Rosette";
import { LargeLogo } from "./SiteLogo";

/** For pages without a session. */
export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden bg-hero px-4 py-8">
      <Rosette className="top-1/2 left-1/2 w-[min(68.75rem,190vw)] -translate-1/2" />
      <div className="relative flex w-full max-w-message flex-col items-center gap-3">
        <LargeLogo />
        {children}
      </div>
    </main>
  );
}
