import { isRefusedScheme } from "@/api/authorise";

/** What the server accepts as a scope. */
const SCOPE = /^[0-9a-zA-Z_]+(?:(?:[:\-.]|:\/\/)[0-9a-zA-Z_]+)*$/;
/** What the server accepts as the name or a value of an extra claim. */
const CLAIM = /^[0-9a-zA-Z_]+(?:[:-][0-9a-zA-Z_]+)*$/;

export const isScope = (text: string): boolean => SCOPE.test(text);
export const isClaim = (text: string): boolean => CLAIM.test(text);

/** The claims that the server writes itself, whatever the groups of a user are. */
const OWN_CLAIMS = new Set([
  "iss",
  "sub",
  "aud",
  "exp",
  "nbf",
  "iat",
  "auth_time",
  "nonce",
  "azp",
  "jti",
  "scopes",
  "name",
  "preferred_username",
  "email",
  "email_verified",
  "updated_at",
]);
export const isOwnClaim = (name: string): boolean => OWN_CLAIMS.has(name);

/** The different values in a text, which spaces or commas separate. */
export const valuesIn = (text: string): string[] => [
  ...new Set(text.split(/[\s,]+/).filter(Boolean)),
];

/** The opposite. */
export const listOf = (values: string[]): string => values.join(", ");

const LOOPBACK = /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/;

export const isWebAddress = (text: string): boolean =>
  /^https?:\/\/\S+$/i.test(text) && URL.canParse(text);

/**
 * Whether the server refuses to send people to an address because it uses `http`. If any address
 * uses `https`, the others have to as well, except on the device of the user.
 */
export function isInsecure(address: string, all: string[]): boolean {
  const url = URL.parse(address);
  return (
    url?.protocol === "http:" &&
    !LOOPBACK.test(url.hostname) &&
    all.some((other) => URL.parse(other)?.protocol === "https:")
  );
}

/** An address as the server compares it. */
export const withoutFragment = (address: string): string => address.replace(/#.*$/, "");

/**
 * Why the server would not send people to an address, or null if it would. It ignores a
 * fragment, so the address of the application would not match.
 */
export function addressProblem(
  text: string,
  existing: string[],
): "invalid" | "fragment" | "exists" | "insecure" | null {
  // An application on a device can have its own scheme.
  const url = /^[a-z][a-z0-9+.-]*:\/\S+$/i.test(text) ? URL.parse(text) : null;
  if (!url || isRefusedScheme(url.protocol)) {
    return "invalid";
  }
  if (url.href.includes("#")) {
    return "fragment";
  }
  if (existing.some((address) => URL.parse(withoutFragment(address))?.href === url.href)) {
    return "exists";
  }
  return isInsecure(text, existing) ? "insecure" : null;
}
