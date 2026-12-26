import type { CustomField, Mail, Profile, ProfileChanges } from "@/api/profile";

/** What the user has entered. */
export interface Draft {
  name: string;
  displayname: string;
  custom: Record<CustomField, string>;
  mail: Mail[];
}

export function draftOf({ values, customFields }: Profile): Draft {
  const custom: Draft["custom"] = {};
  for (const field of customFields) {
    custom[field] = values.custom[field] ?? "";
  }
  return { ...values, custom };
}

/** The attributes that differ from the profile, and that the user can change. */
export function changesOf({ values, canChange, customFields }: Profile, draft: Draft) {
  const changes: ProfileChanges = {};
  for (const attribute of ["name", "displayname"] as const) {
    const value = draft[attribute].trim();
    // What the user did not change can have spaces around it.
    const isEdited = draft[attribute] !== values[attribute] && value !== values[attribute];
    if (canChange(attribute) && isEdited) {
      changes[attribute] = value;
    }
  }
  for (const field of customFields) {
    const value = draft.custom[field] ?? "";
    if (canChange(field) && value !== (values.custom[field] ?? "")) {
      changes[field] = value || null;
    }
  }
  const mail = distinct(draft.mail);
  if (canChange("mail") && !isSame(mail, values.mail)) {
    changes.mail = mail.length > 0 ? mail : null;
  }
  return changes;
}

/** The addresses, each only once. */
function distinct(mail: Mail[]): Mail[] {
  const primaries = new Map<string, boolean>();
  for (const { value, primary } of mail) {
    const address = value.trim();
    primaries.set(address, primary || primaries.get(address) === true);
  }
  return [...primaries].map(([value, primary]) => ({ value, primary }));
}

/** The order has no meaning. */
function isSame(a: Mail[], b: Mail[]): boolean {
  return (
    a.length === b.length &&
    a.every((mail) => b.some((o) => o.value === mail.value && o.primary === mail.primary))
  );
}
