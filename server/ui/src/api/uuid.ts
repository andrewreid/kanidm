const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A UUID from the address, which another site can choose. This is null if it is anything else. */
export function parseUuid(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value : null;
}
