import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { forgetLinkToken, linkToken, type LinkPath } from "./linkToken";

/**
 * The token that the page was opened with. Only this component keeps it, so it is gone when the user
 * leaves or reloads the page.
 */
export function useLinkToken(path: LinkPath): string | null {
  const [token, setToken] = useState(() => linkToken(path));
  useEffect(() => {
    forgetLinkToken();
    // The browser can keep the page and show it again, to somebody else.
    const forget = () => flushSync(() => setToken(null));
    window.addEventListener("pagehide", forget);
    return () => window.removeEventListener("pagehide", forget);
  }, []);
  return token;
}
