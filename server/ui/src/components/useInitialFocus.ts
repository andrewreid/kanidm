import { useEffect, useRef } from "react";

/** Move the focus to an element when it appears. */
export function useInitialFocus<Element extends HTMLElement>() {
  const element = useRef<Element>(null);
  useEffect(() => element.current?.focus(), []);
  return element;
}
