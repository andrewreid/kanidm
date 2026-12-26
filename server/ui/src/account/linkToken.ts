/** The pages that emailed links open. */
export type LinkPath = "/ui/reset" | "/ui/revoke" | "/ui/signup/verify";
const PATHS: readonly string[] = ["/ui/reset", "/ui/revoke", "/ui/signup/verify"];

let link: { path: string; token: string } | null = null;

/**
 * Take the token of an emailed link out of the address. This has to run before everything else, so
 * that the address with the token does not stay in the history, and nothing else here reads it.
 */
export function takeLinkToken(
  { pathname, search }: Pick<Location, "pathname" | "search">,
  history: Pick<History, "replaceState">,
): void {
  const path = pathname.replace(/\/$/, "");
  if (PATHS.includes(path) && search) {
    const token = new URLSearchParams(search).get("token");
    history.replaceState(null, "", path);
    link = token ? { path, token } : null;
  }
}

/** The token that the page was opened with. It is lost when the page is reloaded. */
export function linkToken(path: LinkPath): string | null {
  return link?.path === path ? link.token : null;
}

/** The token was used, or doesn't work. */
export function forgetLinkToken(): void {
  link = null;
}
