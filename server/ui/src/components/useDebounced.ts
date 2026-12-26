import { useEffect, useState } from "react";

const DELAY_MS = 250;

/** The value once it has stayed the same for a moment, to not send a request for every letter. */
export function useDebounced(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}
