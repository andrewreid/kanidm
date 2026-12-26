import * as v from "valibot";
import { request } from "./request";

/**
 * What only service accounts have. These are accounts for software, which signs in with an API token.
 * See "Service accounts" in the web client and HTTP API design.
 */

const Token = v.pipe(
  v.object({
    id: v.string(),
    label: v.string(),
    issuedAt: v.string(),
    expires: v.optional(v.string()),
    scope: v.picklist(["read_only", "read_write"]),
  }),
  v.transform(({ expires = null, scope, ...token }) => ({
    ...token,
    /** Null if it always works. */
    expires,
    canWrite: scope === "read_write",
  })),
);
/** What the server tells about a token, which never includes the token itself. */
export type ApiToken = v.InferOutput<typeof Token>;

/** The attributes as they are in SCIM. */
export const ServiceAccountAttributes = v.object({
  api_token_session: v.optional(v.array(Token), []),
});

export interface NewToken {
  label: string;
  /** Null for a token that always works. */
  expires: Date | null;
  canWrite: boolean;
  /** Whether it has at most 128 characters. */
  isShort: boolean;
}

/** Create a token, and return it. The server never shows it again. */
export function createToken(
  account: string,
  { label, expires, canWrite, isShort }: NewToken,
): Promise<string> {
  const body = {
    label,
    expiry: expires && Math.floor(expires.getTime() / 1000),
    read_write: canWrite,
    compact: isShort,
  };
  return request("POST", tokensOf(account), v.pipe(v.string(), v.nonEmpty()), {
    body,
    hasSecret: true,
  });
}

/** Stop a token from working. This can't be undone. */
export function revokeToken(account: string, token: ApiToken["id"]): Promise<null> {
  return request("DELETE", `${tokensOf(account)}/${encodeURIComponent(token)}`, v.null());
}

const tokensOf = (account: string) =>
  `/v1/service_account/${encodeURIComponent(account)}/_api_token` as const;
