import { cn } from "cn";
import { useState } from "react";
import { firstLetter } from "./firstLetter";

/** The image of an application, or the first letter of its name if there is none to show. */
export function ApplicationIcon({
  image,
  name,
  className,
}: {
  image: string | null;
  name: string;
  className: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return image && image !== failed ? (
    <img
      src={image}
      alt=""
      className={cn("shrink-0 rounded-lg object-contain", className)}
      onError={() => setFailed(image)}
    />
  ) : (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-lg bg-secondary text-xl font-semibold",
        className,
      )}
      aria-hidden
    >
      {firstLetter(name)}
    </span>
  );
}
