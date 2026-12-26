import { useMemo } from "react";
import { encode } from "uqr";

/** Scanners need this much space around the code. */
const BORDER = 4;

/** A QR code, which is always dark on a light background, as scanners expect. */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { size: length, data } = encode(value, { ecc: "M", border: BORDER });
    // One shape for each run of dark squares in a row.
    const runs = data.flatMap((row, y) => {
      const starts = row.flatMap((isDark, x) => (isDark && !row[x - 1] ? [x] : []));
      return starts.map((x) => {
        const end = row.indexOf(false, x);
        const width = (end === -1 ? length : end) - x;
        return `M${x} ${y}h${width}v1h-${width}z`;
      });
    });
    return { size: length, path: runs.join("") };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="size-48 self-center rounded-md bg-white text-black"
    >
      <path d={path} fill="currentColor" />
    </svg>
  );
}
