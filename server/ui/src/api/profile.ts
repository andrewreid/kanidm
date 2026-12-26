import * as v from "valibot";
import { ApiError, NOT_UNIQUE, request } from "./request";

/** The attributes that the caller can use in a way: all of them, or these. */
const Access = v.union([
  v.pipe(
    v.literal("Grant"),
    v.transform(() => "all" as const),
  ),
  v.pipe(
    v.literal("Deny"),
    v.transform((): string[] => []),
  ),
  v.pipe(
    v.strictObject({ Allow: v.array(v.string()) }),
    v.transform(({ Allow }) => Allow),
  ),
]);

const allows = (access: v.InferOutput<typeof Access>, attribute: string) =>
  access === "all" || access.includes(attribute);

/** The name of the attribute of a custom field. */
export type CustomField = `ext_${string}`;

const isCustom = (attribute: string): attribute is CustomField => attribute.startsWith("ext_");

export interface Mail {
  value: string;
  primary: boolean;
}

/** The attributes of a person that they can have on their profile. */
export interface ProfileValues {
  name: string;
  displayname: string;
  /** The primary address is first. */
  mail: Mail[];
  /** Custom fields that have a value, by the name of their attribute. */
  custom: Record<CustomField, string>;
}

export interface Profile {
  values: ProfileValues;
  /** Whether the caller can see, set and remove an attribute now. */
  canChange: (attribute: string) => boolean;
  /** The custom fields that the caller can see, with or without a value, by the name. */
  customFields: CustomField[];
}

const Person = v.pipe(
  v.looseObject({
    name: v.string(),
    displayname: v.string(),
    mail: v.optional(v.array(v.object({ value: v.string(), primary: v.boolean() })), []),
    extAccessCheck: v.object({ search: Access, modifyPresent: Access, modifyRemove: Access }),
  }),
  v.rawTransform(({ dataset: { value }, addIssue, NEVER }): Profile => {
    const { name, displayname, mail, extAccessCheck, ...other } = value;
    const custom: ProfileValues["custom"] = {};
    for (const [attribute, text] of Object.entries(other)) {
      if (isCustom(attribute)) {
        if (typeof text !== "string") {
          addIssue({ message: "A custom field has more than text" });
          return NEVER;
        }
        custom[attribute] = text;
      }
    }
    const { search, modifyPresent, modifyRemove } = extAccessCheck;
    // Without seeing the value, the caller would replace it unknowingly.
    const canChange = (attribute: string) =>
      [search, modifyPresent, modifyRemove].every((access) => allows(access, attribute));
    const readable = search === "all" ? [] : search;
    const customFields = new Set([...Object.keys(custom), ...readable].filter(isCustom));
    return {
      values: {
        name,
        displayname,
        mail: mail.toSorted((a, b) => Number(b.primary) - Number(a.primary)),
        custom,
      },
      canChange,
      customFields: [...customFields].toSorted(),
    };
  }),
);

/** Attributes to set. Null removes one. */
export interface ProfileChanges {
  name?: string;
  displayname?: string;
  mail?: Mail[] | null;
  [custom: CustomField]: string | null;
}

export function getProfile(uuid: string, signal: AbortSignal): Promise<Profile> {
  const path = `/scim/v1/Person/${encodeURIComponent(uuid)}?extAccessCheck=true` as const;
  return request("GET", path, Person, { signal });
}

/** Change only these attributes, and return the profile that results. */
export function saveProfile(id: string, changes: ProfileChanges): Promise<Profile> {
  const body = { id, extAccessCheck: true, ...changes };
  return request("PUT", "/scim/v1/Entry", Person, { body });
}

/** The attributes with values that somebody else has already. */
export function conflictsOf(error: unknown): string[] {
  const isConflict = error instanceof ApiError && error.code === NOT_UNIQUE;
  return isConflict ? v.parse(v.array(v.string()), error.details) : [];
}
