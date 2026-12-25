import type { ReactNode } from "react";
import { LargeLogo } from "./SiteLogo";

const ANGLES = Array.from({ length: 15 }, (_, index) => index * 12);

/** For pages without a session. */
export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden bg-hero px-4 py-8">
      <svg
        viewBox="0 0 400 400"
        fill="none"
        stroke="currentColor"
        className="pointer-events-none absolute top-1/2 left-1/2 w-[min(68.75rem,190vw)] -translate-1/2 text-hero-line"
        aria-hidden
      >
        {ANGLES.map((angle) => (
          <ellipse
            key={angle}
            cx="200"
            cy="200"
            rx="190"
            ry="70"
            transform={`rotate(${angle} 200 200)`}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <div className="relative flex w-full max-w-message flex-col items-center gap-3">
        <LargeLogo />
        {children}
      </div>
    </main>
  );
}
