import { SearchIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "cn";
import { inputStyle } from "./Field";

export function SearchField({ label, ...props }: { label: string } & ComponentProps<"input">) {
  return (
    <div className="relative max-w-85 flex-[1_1_16.25rem]">
      <SearchIcon
        className="pointer-events-none absolute top-1/2 left-3 size-4.5 -translate-y-1/2 text-muted-foreground"
        strokeWidth={1.8}
        aria-hidden
      />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        className={cn(inputStyle, "pl-10")}
        {...props}
      />
    </div>
  );
}
