import { cn } from "cn";

const TONES = {
  neutral: "bg-secondary",
  success: "bg-success-soft text-success",
  destructive: "bg-destructive-soft text-destructive",
};

export function Badge({
  children,
  tone = "neutral",
}: {
  children: string;
  tone?: keyof typeof TONES;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-h-6 items-center rounded-sm px-2 text-xs font-medium whitespace-nowrap",
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}
