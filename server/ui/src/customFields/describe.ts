import type { CustomFields, Definition, FieldChanges, Own } from "@/api/customFields";
import { shortName, type Entry, type Reference } from "@/api/entry";
import { isBuiltIn, titleOf as groupTitle } from "@/entry/describe";

/** The most that a server can have. */
export const MAX_FIELDS = 64;

/** What to call a field. */
export const titleOf = ({ label, name }: Pick<Definition, "label" | "name">): string =>
  label ?? name;

type Publication = CustomFields["publication"];

/** Whether the user can change labels on this server, once editing is unlocked. */
export const canRelabel = (publication: Publication): boolean =>
  publication !== null && publication.state === "ready" && publication.canPublish;

/** The same for changing who has access to a field. */
export const canChangeAccess = (publication: Publication, { access }: Definition): boolean =>
  publication !== null && publication.canGrant && access !== null;

/** The same for adding a field, which always has a label and access. */
export const canAdd = ({ fields, publication }: CustomFields): boolean =>
  canRelabel(publication) && publication?.canGrant === true && fields.length < MAX_FIELDS;

export interface AccessDraft {
  /** The UUID of the group. Empty for nobody. */
  group: string;
  own: Own;
}

/** What the user has entered. */
export type FieldDraft = AccessDraft & { label: string };

export const draftOf = ({ label, access }: Definition): FieldDraft => ({
  label: label ?? "",
  group: access?.group?.uuid ?? "",
  own: access?.own ?? "hidden",
});

/** What differs from the field. The server only takes all of the access together. */
export function changesOf(field: Definition, draft: FieldDraft): FieldChanges {
  const before = draftOf(field);
  const label = draft.label.trim();
  const { group, own } = draft;
  return {
    // A label that the user didn't touch stays, also if it isn't what this makes of it.
    ...(draft.label !== before.label && label !== before.label && { label }),
    ...((group !== before.group || own !== before.own) && {
      access: { group: group || null, own },
    }),
  };
}

/** The groups to choose from. Those that came with the server are last. */
export function groupOptions(
  groups: Entry[],
  /** These are offered too, even if they are not in the list. */
  kept: Reference[],
): { value: string; label: string }[] {
  const options = groups
    .map((group) => ({ value: group.uuid, label: groupTitle(group), isLast: isBuiltIn(group) }))
    .toSorted((a, b) => Number(a.isLast) - Number(b.isLast) || a.label.localeCompare(b.label))
    .map(({ value, label }) => ({ value, label }));
  const missing = kept
    .filter(({ uuid }) => !options.some(({ value }) => value === uuid))
    .map(({ uuid, value }) => ({ value: uuid, label: shortName(value) }));
  return [...missing, ...options];
}
