import * as v from "valibot";
import { conflictsOf, Reference, type CustomField } from "./entry";
import { ApiError, request } from "./request";

/**
 * The text fields that an operator adds to every person. An entry only has their values. See "Custom
 * person fields" in the web client and HTTP API design.
 */

const Own = v.picklist(["hidden", "shown", "changeable"]);
/** What people can do with a field on their own profile. */
export type Own = v.InferOutput<typeof Own>;

const Access = v.object({
  /** Who can see and change the field of others. Null if this gives access to nobody. */
  group: v.nullable(Reference),
  own: Own,
  /** The names of other access rules for the field, which can allow more. */
  others: v.array(v.string()),
});

const Definition = v.object({
  /** The name of the attribute, which never changes. */
  name: v.custom<CustomField>((name) => typeof name === "string" && name.startsWith("ext_")),
  uuid: v.string(),
  /** What people see, if somebody has set it. */
  label: v.nullable(v.string()),
  /** Null if the user can't see all of it. */
  access: v.nullable(Access),
});
/** A custom field itself, and not the value that somebody has. */
export type Definition = v.InferOutput<typeof Definition>;

const Publication = v.object({
  /** Whether this server can add and relabel fields. */
  state: v.picklist(["ready", "elsewhere", "paused", "unset"]),
  /** The server that can. Null if none was chosen. */
  publisher: v.nullable(v.string()),
  /** No field has ever had a label. Servers with an older version don't know them. */
  firstLabel: v.boolean(),
  /** Whether the user can add and relabel fields once editing is unlocked. */
  canPublish: v.boolean(),
  /** The same for changing who has access. */
  canGrant: v.boolean(),
});
export type Publication = v.InferOutput<typeof Publication>;

const CustomFields = v.object({
  fields: v.array(Definition),
  /** Null if the user can only see the fields that they can read. */
  publication: v.nullable(Publication),
});
export type CustomFields = v.InferOutput<typeof CustomFields>;

/** Every custom field that the user can see. */
export function listCustomFields(signal: AbortSignal): Promise<CustomFields> {
  return request("GET", PATH, CustomFields, { signal });
}

export interface NewAccess {
  /** The UUID of a group, or null for nobody. */
  group: string | null;
  own: Own;
}

export interface NewField {
  name: string;
  label: string;
  access: NewAccess;
}

/** Add a field to every person. It can't be removed or renamed. */
export function addCustomField({ name, label, access }: NewField): Promise<null> {
  return request("POST", PATH, v.null(), { body: { name, label, access } });
}

export type FieldChanges = Partial<Omit<NewField, "name">>;

/** Change only these. */
export function changeCustomField(name: string, changes: FieldChanges): Promise<null> {
  return request("PATCH", `${PATH}/${encodeURIComponent(name)}`, v.null(), { body: changes });
}

const PATH = "/scim/v1/PersonField";

/** Another field has the name of a new one. */
export const isNameTaken = (error: unknown): boolean =>
  conflictsOf(error).includes("domain_schema_manifest");

/** The group that should get access was deleted, or the field does not exist. */
export const isGone = (error: unknown): boolean =>
  error instanceof ApiError && error.code === "nomatchingentries";
