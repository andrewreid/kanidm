import { listEntries } from "@/api/administration";
import { ApiError } from "@/api/request";
import { parseUuid } from "@/api/uuid";

export class EligibilityError extends Error {
  readonly reason: "missing" | "ambiguous" | "unavailable" | "used";
  readonly principal: string;

  constructor(reason: EligibilityError["reason"], principal: string) {
    super("Could not resolve an eligible person or group");
    this.reason = reason;
    this.principal = principal;
  }
}

/** Resolve only exact identifiers under the caller's SCIM permissions. */
export async function resolveEligible(name: string, signal: AbortSignal): Promise<string> {
  const id = parseUuid(name)?.toLowerCase();
  const literal = JSON.stringify(id ?? name);
  const filter = id ? `uuid eq ${literal}` : `(name eq ${literal} or spn eq ${literal})`;
  const lists = await Promise.all([
    listEntries("person", { filter }, signal),
    listEntries("group", { filter }, signal),
  ]).catch((error: unknown) => {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      // The session and its editing privileges are refreshed by the shared error handling.
      throw error;
    }
    throw new EligibilityError("unavailable", name);
  });
  const matches = new Set<string>();
  for (const { total, entries } of lists) {
    if (total !== entries.length) {
      throw new EligibilityError("unavailable", name);
    }
    for (const entry of entries) {
      const uuid = parseUuid(entry.uuid)?.toLowerCase();
      if (!uuid || (id && uuid !== id)) {
        throw new EligibilityError("unavailable", name);
      }
      matches.add(uuid);
    }
  }
  const [uuid] = matches;
  if (!uuid) {
    throw new EligibilityError("missing", name);
  }
  if (matches.size !== 1) {
    throw new EligibilityError("ambiguous", name);
  }
  return uuid;
}
