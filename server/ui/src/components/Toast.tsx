import { useCallback, useEffect, useRef, useState } from "react";

const DURATION_MS = 3500;

/** A message that disappears by itself, and a function to show one. */
export function useToast(): [string, (text: string) => void] {
  const [text, setText] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = useCallback((value: string) => {
    clearTimeout(timer.current);
    setText(value);
    timer.current = setTimeout(() => setText(""), DURATION_MS);
  }, []);
  return [text, show];
}

/** Screen readers only announce changes, so this is always there. */
export function Toast({ text }: { text: string }) {
  return (
    <output className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
      {text && (
        <span className="rounded-lg border border-toast-border bg-toast px-4.5 py-3 text-toast-foreground shadow-floating">
          {text}
        </span>
      )}
    </output>
  );
}
