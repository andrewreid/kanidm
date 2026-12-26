import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

const DURATION_MS = 2000;

/** Copy text, and say so for a moment. Browsers can refuse this, which leaves the text to select. */
export function useCopy(
  text: string,
  onCopied?: () => void,
): { isCopied: boolean; copy: () => void } {
  const [isCopied, setIsCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) {
      return undefined;
    }
    const timer = setTimeout(() => setIsCopied(false), DURATION_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => {
        setIsCopied(true);
        onCopied?.();
      },
      () => setIsCopied(false),
    );
  };
  return { isCopied, copy };
}

/** Text to use somewhere else, with a button to copy it. */
export function CopyText({
  children,
  value = children,
  label,
}: {
  /** The text as it is easiest to read. */
  children: string;
  value?: string;
  /** Says what the button copies. */
  label: string;
}) {
  const { t } = useTranslation();
  const { isCopied, copy } = useCopy(value);
  const Icon = isCopied ? CheckIcon : CopyIcon;
  return (
    <div className="flex items-center gap-1.5 rounded-md bg-secondary py-2.5 pr-2.5 pl-3.5">
      <span className="min-w-0 flex-1 font-mono text-sm wrap-anywhere">{children}</span>
      <Button variant="ghost" size="icon" aria-label={label} onClick={copy}>
        <Icon className="size-4" strokeWidth={1.8} aria-hidden />
      </Button>
      <output className="sr-only">{isCopied && t("actions.copied")}</output>
    </div>
  );
}
