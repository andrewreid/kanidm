import { useEffect, useState } from "react";
import { forgetLinkToken, linkToken, type LinkPath } from "./linkToken";

/**
 * The token that the page was opened with. Only this component keeps it, so it is gone when the user
 * leaves or reloads the page.
 */
export function useLinkToken(path: LinkPath): string | null {
  const [token] = useState(() => linkToken(path));
  useEffect(forgetLinkToken, []);
  return token;
}
