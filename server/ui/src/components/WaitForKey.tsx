import { KeyIcon } from "lucide-react";
import { useInitialFocus } from "@/components/useInitialFocus";

/** Shown in a dialog while the browser asks for a passkey or security key. */
export function WaitForKey({ children }: { children: string }) {
  return (
    <output
      ref={useInitialFocus<HTMLOutputElement>()}
      tabIndex={-1}
      className="flex items-center gap-3 rounded-md bg-secondary p-3.5 outline-none"
    >
      <KeyIcon className="size-5.5" strokeWidth={1.8} aria-hidden />
      {children}
    </output>
  );
}
