import * as v from "valibot";

/** What the server returns for a new token. A standard one is long. */
export const TOKEN = `synthetic-token-${"0123456789".repeat(30)}`;
export const SHORT_TOKEN = "synthetic-short-token";

const NewToken = v.strictObject({
  label: v.string(),
  /** In seconds since 1970. */
  expiry: v.nullable(v.pipe(v.number(), v.integer())),
  read_write: v.boolean(),
  compact: v.boolean(),
});
const Tokens = v.optional(v.array(v.looseObject({ id: v.string() })), []);

const toDate = (seconds: number) => new Date(seconds * 1000).toISOString();

/** Adds a token to a service account as kanidmd does, and returns it. */
export function createToken(
  entry: Record<string, unknown>,
  body: unknown,
  { id, issuedBy }: { id: string; issuedBy: string },
): string {
  const { label, expiry, read_write, compact } = v.parse(NewToken, body);
  entry["api_token_session"] = [
    ...v.parse(Tokens, entry["api_token_session"]),
    {
      id,
      label,
      issuedBy,
      issuedAt: new Date().toISOString(),
      scope: read_write ? "read_write" : "read_only",
      ...(expiry !== null && { expires: toDate(expiry) }),
    },
  ];
  return compact ? SHORT_TOKEN : TOKEN;
}

/** Returns whether the account had this token. */
export function revokeToken(entry: Record<string, unknown>, id: string | undefined): boolean {
  const tokens = v.parse(Tokens, entry["api_token_session"]);
  const others = tokens.filter((token) => token.id !== id);
  if (others.length > 0) {
    entry["api_token_session"] = others;
  } else {
    // Without tokens, an entry doesn't have the attribute.
    delete entry["api_token_session"];
  }
  return others.length < tokens.length;
}
