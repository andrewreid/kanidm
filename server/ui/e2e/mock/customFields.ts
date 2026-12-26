import type { Route } from "@playwright/test";
import * as v from "valibot";

type Handler = (route: Route) => Promise<void>;
type Json = (body: unknown, status?: number) => Handler;

const Access = v.strictObject({
  group: v.nullable(v.pipe(v.string(), v.uuid())),
  own: v.picklist(["hidden", "shown", "changeable"]),
});
const NewField = v.strictObject({ name: v.string(), label: v.string(), access: Access });
const Change = v.pipe(
  v.strictObject({ label: v.optional(v.string()), access: v.optional(Access) }),
  v.check((change) => Object.keys(change).length > 0, "Nothing to change"),
);

export interface MockField extends v.InferOutput<typeof Access> {
  name: string;
  uuid: string;
  label: string | null;
  /** The names of access rules that the page didn't make. */
  others: string[];
  /** The user can't see one of the access rules. */
  hasHiddenRule?: boolean;
}

const MOST_FIELDS = 64;
const isName = (name: string) => /^ext_[a-z][a-z0-9_]{0,59}$/.test(name);
const isLabel = (label: string) => /^\P{Cc}{1,64}$/u.test(label) && label === label.trim();

/** The custom fields of people as kanidmd answers them. */
export class MockCustomFields {
  fields: MockField[];
  /** What the user can do once editing is unlocked. Most people can't do any of this. */
  permissions = { canRead: false, canPublish: false, canGrant: false };
  state: "ready" | "elsewhere" | "paused" | "unset" = "ready";
  firstLabel = false;
  /** This answers every request for the fields. */
  list: Handler | null = null;
  readonly #json: Json;
  /** The name of a group. Undefined if there is none with this UUID. */
  readonly #nameOf: (group: string | null) => string | undefined;

  constructor(json: Json, nameOf: (group: string | null) => string | undefined, all: MockField[]) {
    this.#json = json;
    this.#nameOf = nameOf;
    this.fields = structuredClone(all);
  }

  /** Let the user add and change fields. */
  administer(): void {
    this.permissions = { canRead: true, canPublish: true, canGrant: true };
  }

  get administration() {
    const { canRead, canPublish, canGrant } = this.permissions;
    return { view: canRead, create: canRead && canPublish && canGrant };
  }

  /** `readable` has the attributes that the user can read of other people. */
  get(readable: string[]): Handler {
    if (this.list) {
      return this.list;
    }
    const { canRead, canPublish, canGrant } = this.permissions;
    const { state, firstLabel } = this;
    const publisher = state === "unset" ? null : "idm-primary.example.com";
    return this.#json({
      fields: this.fields
        .filter(({ name, own }) => canRead || own !== "hidden" || readable.includes(name))
        .toSorted((a, b) => (a.name < b.name ? -1 : 1))
        .map(({ name, uuid, label, group, own, others, hasHiddenRule }) => {
          const value = this.#nameOf(group);
          const access = {
            group: value === undefined ? null : { uuid: group, value: `${value}@example.com` },
            own,
            others,
          };
          return {
            name,
            uuid,
            label,
            access: canRead && canGrant && !hasHiddenRule ? access : null,
          };
        }),
      publication: canRead ? { state, publisher, firstLabel, canPublish, canGrant } : null,
    });
  }

  /** `POST /scim/v1/PersonField` or `PATCH /scim/v1/PersonField/{key}`, while editing is unlocked. */
  change(method: string, key: string | undefined, body: unknown): Handler {
    if (method === "POST" && key === undefined) {
      return this.#create(v.parse(NewField, body));
    }
    if (method === "PATCH" && key !== undefined) {
      return this.#update(key, v.parse(Change, body));
    }
    throw new Error(`Unexpected ${method} of custom fields`);
  }

  #create({ name, label, access }: v.InferOutput<typeof NewField>): Handler {
    if (!this.#canPublish || !this.permissions.canGrant) {
      return this.#cannotPublish();
    }
    if (!isName(name) || !isLabel(label)) {
      return this.#unacceptable();
    }
    if (this.fields.some((field) => field.name === name)) {
      const conflict = { conflicting_attributes: ["domain_schema_manifest"] };
      return this.#json({ error: "Attribute uniqueness error", ...conflict }, 409);
    }
    if (this.fields.length >= MOST_FIELDS) {
      return this.#unacceptable();
    }
    if (this.#isGone(access.group)) {
      return this.#json("nomatchingentries", 404);
    }
    const uuid = `44444444-0000-4000-8000-${String(this.fields.length).padStart(12, "0")}`;
    this.fields.push({ name, uuid, label, ...access, others: [] });
    this.firstLabel = false;
    return this.#json(null);
  }

  #update(key: string, { label, access }: v.InferOutput<typeof Change>): Handler {
    if (!this.permissions.canRead || (access && !this.permissions.canGrant)) {
      return this.#json("accessdenied", 403);
    }
    if (label !== undefined && !this.#canPublish) {
      return this.#cannotPublish();
    }
    const field = this.fields.find(({ name }) => name === key);
    if (!field || (access && this.#isGone(access.group))) {
      return this.#json("nomatchingentries", 404);
    }
    if (label !== undefined) {
      if (!isLabel(label)) {
        return this.#unacceptable();
      }
      field.label = label;
      this.firstLabel = false;
    }
    Object.assign(field, access);
    return this.#json(null);
  }

  get #canPublish() {
    return this.permissions.canPublish && this.state === "ready";
  }
  /** The server only checks the pause for somebody who could publish otherwise. */
  #cannotPublish = () =>
    this.permissions.canPublish && this.state === "paused"
      ? this.#unacceptable()
      : this.#json("accessdenied", 403);
  #isGone = (group: string | null) => group !== null && this.#nameOf(group) === undefined;
  #unacceptable = () => this.#json({ schemaviolation: { invalidattributesyntax: "" } }, 400);
}
