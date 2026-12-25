import type { ComponentProps } from "react";
import { cn } from "cn";

export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("rounded-xl border bg-card p-5", className)} {...props} />;
}
