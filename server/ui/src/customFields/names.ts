const PREFIX = "ext_";
const MAX_LENGTH = 64;

/** What the server accepts as the name of a new field. */
export const FIELD_NAME = /^ext_[a-z][a-z0-9_]{0,59}$/;

/** A name for a field with this label. Empty if the label has nothing to use in it. */
export function nameFor(label: string): string {
  const name = label
    .normalize("NFKD")
    // The accents, which are separate characters now.
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replace(/^[0-9_]+/, "")
    .slice(0, MAX_LENGTH - PREFIX.length)
    .replace(/_$/, "");
  return name && `${PREFIX}${name}`;
}

/** The problem with a label, if there is one. */
export function labelProblem(label: string): "empty" | "tooLong" | null {
  if (!label) {
    return "empty";
  }
  // The server counts characters and not UTF-16 units.
  return Array.from(label).length > MAX_LENGTH ? "tooLong" : null;
}
