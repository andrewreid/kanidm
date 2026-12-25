const HOME = "/ui";
const LOGIN = "/ui/login";

const isWithin = (path: string, parent: string) => path === parent || path.startsWith(`${parent}/`);

/** The router ignores case, encoding and repeated slashes. */
function isLoginPage(path: string): boolean {
  return isWithin(decodeURIComponent(path).replaceAll(/\/+/g, "/").toLowerCase(), LOGIN);
}

/**
 * Where to go after signing in: a page of this client, and otherwise the home page. The value comes
 * from the address, so another site can choose it.
 */
export function safeReturnTo(value: unknown): string {
  // Browsers read a backslash as a slash, and ignore tabs and line breaks.
  if (typeof value !== "string" || !value.startsWith("/") || /[\\\p{Cc}]/u.test(value)) {
    return HOME;
  }
  const url = URL.parse(value, window.location.origin);
  if (
    url?.origin !== window.location.origin ||
    !isWithin(url.pathname, HOME) ||
    // A percent sign that encodes nothing.
    /%(?![0-9a-f]{2})/i.test(url.pathname) ||
    // This would return here for ever.
    isLoginPage(url.pathname)
  ) {
    return HOME;
  }
  // The server refuses a login with such an address, and no page needs one.
  const address = url.pathname + url.search;
  const isRefused =
    address.length > 2048 || /%(?:[01]|7f|5c)/i.test(address) || /%2[ef5]/i.test(url.pathname);
  return isRefused ? HOME : address;
}

/** The current page, for returning to it later. */
function currentPage(): string {
  return safeReturnTo(window.location.pathname + window.location.search);
}

/** The parameters of a link to the login page that returns to the current page. */
export function loginSearch(): { return_to?: string } {
  const page = currentPage();
  return page === HOME || page === `${HOME}/` ? {} : { return_to: page };
}
