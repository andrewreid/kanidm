import { cn } from "cn";

const ANGLES = Array.from({ length: 15 }, (_, index) => index * 12);

/** The decoration of dark backgrounds. The parent decides the size and place. */
export function Rosette({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 400 400"
      fill="none"
      stroke="currentColor"
      className={cn("pointer-events-none absolute text-hero-line", className)}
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
  );
}
