import type { Request, Route } from "@playwright/test";
import * as v from "valibot";
import { CLIENT_ATTRIBUTES, changeClient } from "./clients.ts";

type Handler = (route: Route) => Promise<void>;
type Json = (body: unknown, status?: number) => Handler;

export interface MockEntry {
  id: string;
  class: string[];
  name: string;
  displayname?: string;
  /** The IDs of the direct members of a group. */
  member?: string[];
  dynmember?: string[];
  entry_managed_by?: string | null;
  [attribute: string]: unknown;
}

const id = (number: number) => `33333333-0000-4000-8000-${String(number).padStart(12, "0")}`;

export const person = (number: number, name: string, displayname: string, more = {}) => ({
  id: id(number),
  class: ["account", "object", "person"],
  name,
  displayname,
  mail: [{ value: `${name}@example.com`, primary: true }],
  ...more,
});
export const group = (number: number, name: string, more = {}): MockEntry => ({
  id: id(number),
  class: ["group", "object"],
  name,
  ...more,
});

export const CAROL = person(1, "carol", "Carol Jones", { legalname: "Caroline Jones" });
export const DAVE = person(2, "dave", "Dave Smith", { account_expire: "2020-01-01T00:00:00Z" });
export const STAFF = group(11, "staff", {
  description: "Everybody at work",
  entry_managed_by: CAROL.id,
  member: [CAROL.id, DAVE.id],
});
export const ADMINS = group(12, "idm_people_admins", {
  class: ["builtin", "group", "object"],
  description: "Builtin people administrators",
  member: [],
});
export const EVERYBODY = group(13, "idm_all_persons", {
  class: ["builtin", "dyngroup", "group", "object"],
  dynmember: [CAROL.id, DAVE.id],
});
export const ROBOT: MockEntry = {
  id: id(21),
  class: ["account", "object", "service_account"],
  name: "robot",
  displayname: "Robot",
};

const clientKey = (keyId: string, usage: string, more = {}) => ({
  keyId,
  usage,
  status: "valid",
  validFrom: "1970-01-01T00:00:00Z",
  ...more,
});
/** An OAuth2 client on a server, which nobody can sign in to yet. */
export const client = (number: number, name: string, displayname: string, more = {}) => ({
  id: id(number),
  class: ["account", "oauth2_resource_server", "oauth2_resource_server_basic", "object"],
  name,
  displayname,
  oauth2_rs_origin_landing: `https://${name}.example/`,
  key_internal_data: [clientKey("aaaa1111", "jws_es256"), clientKey("bbbb2222", "jwe_a256gcm")],
  ...more,
});
export const WIKI = client(31, "wiki", "Team Wiki", {
  oauth2_rs_origin: ["https://wiki.example/callback"],
  oauth2_rs_scope_map: [{ group: STAFF.id, scopes: ["openid", "profile", "wiki:read"] }],
  oauth2_rs_sup_scope_map: [{ group: ADMINS.id, scopes: ["admin"] }],
  oauth2_rs_claim_map: [{ group: STAFF.id, claim: "role", joinChar: ";", values: ["editor"] }],
  oauth2_rs_basic_secret: "synthetic-secret-1",
});
export const NOTES = client(32, "notes", "Notes", {
  class: ["account", "oauth2_resource_server", "oauth2_resource_server_public", "object"],
});

const READABLE = [
  ...CLIENT_ATTRIBUTES,
  "account_expire",
  "account_valid_from",
  "class",
  "description",
  "directmemberof",
  "displayname",
  "dynmember",
  "entry_managed_by",
  "legalname",
  "mail",
  "member",
  "name",
  "passkeys",
  "spn",
  "uuid",
];
const REFERENCES = ["member", "dynmember", "directmemberof"];
/** These have a group in every value. */
const GROUP_MAPS = ["oauth2_rs_scope_map", "oauth2_rs_sup_scope_map", "oauth2_rs_claim_map"];
const GROUP_MAP = v.array(v.looseObject({ group: v.string() }));
const TYPES = { person: "person", group: "group", oauth2service: "oauth2_resource_server" };
const NAMES = v.array(v.string());
const ATTRIBUTES = v.looseObject({});

/** People, groups and OAuth2 clients as kanidmd answers them, for the filters that the client uses. */
export class MockDirectory {
  administration = {
    person: { view: false, create: false },
    group: { view: false, create: false },
    oauth2_client: { view: false, create: false },
  };
  entries: MockEntry[] = structuredClone([
    CAROL,
    DAVE,
    STAFF,
    ADMINS,
    EVERYBODY,
    ROBOT,
    WIKI,
    NOTES,
  ]);
  /** What the user can read. */
  readable = READABLE;
  /** What the user can change once editing is unlocked, for an entry that isn't built in. */
  changeable = [...READABLE, "key_action_rotate", "key_action_revoke"];
  canDelete = true;
  /** The method, path and body of every request for a change, in order. */
  readonly changes: [string, string, unknown][] = [];
  /** The filter of every request for a list, in order. */
  readonly filters: string[] = [];
  /** These answer the next requests for changes, before the behaviour below. */
  readonly answers: Handler[] = [];
  /** This answers every request for a list. */
  list: Handler | null = null;
  /** This answers every request for the secret of an OAuth2 client. */
  secret: Handler | null = null;
  readonly #json: Json;

  constructor(json: Json) {
    this.#json = json;
  }

  /** Let the user see and create every type of entry. */
  administer(): void {
    const all = { view: true, create: true };
    this.administration = { person: all, group: all, oauth2_client: all };
  }

  /** Answers a request that is about these entries. Null if this one is not. */
  handle(request: Request, isUnlocked: boolean): Handler | null {
    const url = new URL(request.url());
    const { pathname } = url;
    const method = request.method();
    if (pathname === "/v1/self/_administration") {
      return this.#json(this.administration);
    }
    const [, type, key] =
      /^\/scim\/v1\/(Person|Group|OAuth2Service|Entry)(?:\/([^/]+))?$/.exec(pathname) ?? [];
    const [, application, path] =
      /^\/v1\/oauth2\/(33333333-[^/]+)\/(.+)$/.exec(pathname)?.map(decodeURIComponent) ?? [];
    const [, target] = /^\/v1\/group\/([^/]+)\/_attr\/member$/.exec(pathname) ?? [];
    const [, account] =
      /^\/v1\/person\/([^/]+)\/_credential\/_update_intent\//.exec(pathname) ?? [];
    if (!type && !target && !account && !application) {
      return null;
    }
    if (method === "GET" && application) {
      // The image, which the browser requests.
      return path === "_basic_secret"
        ? (this.secret ?? this.#json(this.#find(application)?.["oauth2_rs_basic_secret"] ?? null))
        : null;
    }
    if (method === "GET" && type) {
      return key ? this.#get(type, key, isUnlocked) : this.#search(type, url, isUnlocked);
    }
    // Only the request for an image has a form.
    const body: unknown = path === "_image" ? request.postData() : request.postDataJSON();
    this.changes.push([method, pathname, body]);
    const answer = this.answers.shift();
    if (answer) {
      return answer;
    }
    if (!isUnlocked) {
      return this.#json("accessdenied", 403);
    }
    if (account) {
      return this.#json({ token: "synthetic-reset", expiry_time: 4_102_444_800 });
    }
    if (application && path) {
      return this.#changeClient(application, method, path, body);
    }
    if (target) {
      return this.#changeMembers(method, target, v.parse(NAMES, body));
    }
    const attributes = v.parse(ATTRIBUTES, body ?? {});
    switch (`${method} ${type}`) {
      case "POST Person":
        return this.#create(["account", "object", "person"], attributes, isUnlocked);
      case "POST Group":
        return this.#create(["group", "object"], attributes, isUnlocked);
      case "POST OAuth2Service":
        return this.#create(
          key === "_public" ? NOTES.class : WIKI.class,
          {
            ...attributes,
            oauth2_rs_basic_secret: key === "_public" ? null : "synthetic-secret-1",
          },
          isUnlocked,
        );
      case "DELETE Entry":
        this.entries = this.entries.filter((entry) => entry.id !== key);
        return this.#json(null);
      default:
        return this.#update(attributes, isUnlocked);
    }
  }

  #find(key: unknown): MockEntry | undefined {
    return this.entries.find((entry) => entry.id === key || entry.name === key);
  }

  #get(type: string, key: string, isUnlocked: boolean): Handler {
    const entry = this.#find(key);
    return entry && isOfType(entry, type)
      ? this.#json(this.#show(entry, isUnlocked))
      : this.#json("nomatchingentries", 404);
  }

  #search(type: string, { searchParams }: URL, isUnlocked: boolean): Handler {
    const filter = searchParams.get("filter") ?? "";
    this.filters.push(filter);
    if (this.list) {
      return this.list;
    }
    const matches = parseFilter(filter);
    const found = this.entries
      .filter((entry) => isOfType(entry, type) && matches(this.#attributes(entry), this.readable))
      .toSorted((a, b) => a.name.localeCompare(b.name));
    const start = Number(searchParams.get("startIndex") ?? 1) - 1;
    const count = Number(searchParams.get("count") ?? found.length);
    if (start > 0 && start >= found.length) {
      return this.#json("sc0029paginationoutofbounds", 400);
    }
    return this.#json({
      schemas: [],
      totalResults: found.length,
      resources: found.slice(start, start + count).map((entry) => this.#show(entry, isUnlocked)),
    });
  }

  /** The attributes with every value that filters use. */
  #attributes(entry: MockEntry): Record<string, unknown> {
    const isMember = ({ member, dynmember }: MockEntry) =>
      [...(member ?? []), ...(dynmember ?? [])].includes(entry.id);
    const directmemberof = this.entries.filter(isMember).map((other) => other.id);
    return { ...entry, uuid: entry.id, spn: `${entry.name}@example.com`, directmemberof };
  }

  #show(entry: MockEntry, isUnlocked: boolean) {
    const shown: Record<string, unknown> = {};
    const reference = (uuid: unknown) => {
      const other = this.#find(uuid);
      return { uuid, value: other ? `${other.name}@example.com` : uuid };
    };
    for (const [name, value] of Object.entries(this.#attributes(entry))) {
      if (this.readable.includes(name) || name.startsWith("ext_")) {
        if (REFERENCES.includes(name)) {
          shown[name] = v.parse(NAMES, value).map(reference);
        } else if (GROUP_MAPS.includes(name)) {
          shown[name] = v.parse(GROUP_MAP, value).map(({ group: uuid, ...more }) => ({
            ...more,
            group: reference(uuid).value,
            groupUuid: uuid,
          }));
        } else if (name !== "oauth2_rs_basic_secret") {
          shown[name] = name === "entry_managed_by" && value ? reference(value) : value;
        }
      }
    }
    const isBuiltIn = entry.class.includes("builtin");
    const access = isUnlocked
      ? { Allow: isBuiltIn ? this.changeable.filter((name) => name === "member") : this.changeable }
      : "Deny";
    return {
      ...shown,
      id: entry.id,
      schemas: [],
      extAccessCheck: {
        ident: entry.id,
        delete: isUnlocked && this.canDelete && !isBuiltIn,
        search: { Allow: this.readable },
        modifyPresent: access,
        modifyRemove: access,
      },
    };
  }

  #create(classes: string[], attributes: object, isUnlocked: boolean): Handler {
    const { name } = v.parse(v.looseObject({ name: v.string() }), attributes);
    if (this.#find(name)) {
      return this.#taken("name");
    }
    const entry = { ...attributes, id: id(100 + this.entries.length), name, class: classes };
    this.entries.push(entry);
    return this.#json(this.#show(entry, isUnlocked));
  }

  #update({ id: key, extAccessCheck: _check, ...changes }: MockAttributes, isUnlocked: boolean) {
    const entry = this.#find(key);
    if (!entry) {
      return this.#json("nomatchingentries", 404);
    }
    const other = this.#find(changes["name"]);
    if (other && other !== entry) {
      return this.#taken("name");
    }
    const manager = changes["entry_managed_by"];
    if (manager) {
      const found = this.#find(manager);
      if (!found) {
        return this.#unknown();
      }
      changes["entry_managed_by"] = found.id;
    }
    Object.assign(entry, changes);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) {
        delete entry[name];
      }
    }
    return this.#json(this.#show(entry, isUnlocked));
  }

  #changeClient(key: string, method: string, path: string, body: unknown): Handler {
    const entry = this.#find(key);
    const [action, first, second] = path.split("/");
    // The group is always last.
    const isForGroup = second !== undefined || (action?.endsWith("_scopemap") ?? false);
    const found = this.#find(second ?? first);
    if (!entry || !action || (isForGroup && !found)) {
      return this.#json("nomatchingentries", 404);
    }
    changeClient(entry, { method, action, name: first, group: found?.id, body });
    return this.#json(null);
  }

  #changeMembers(method: string, key: string, names: string[]): Handler {
    const target = this.#find(key);
    const members = names.map((name) => this.#find(name)?.id);
    if (!target) {
      return this.#json("nomatchingentries", 404);
    }
    const before = target.member ?? [];
    if (method === "DELETE") {
      target.member = before.filter((member) => !members.includes(member));
      return this.#json(null);
    }
    const known = members.filter((member) => member !== undefined);
    if (known.length < members.length) {
      return this.#unknown();
    }
    target.member = [...before, ...known];
    return this.#json(null);
  }

  #taken = (attribute: string) =>
    this.#json({ error: "Attribute uniqueness error", conflicting_attributes: [attribute] }, 409);
  #unknown = () =>
    this.#json({ plugin: { referentialintegrity: "Uuid referenced not found" } }, 400);
}

type MockAttributes = v.InferOutput<typeof ATTRIBUTES>;

const isOfType = (entry: MockEntry, type: string) =>
  type === "Entry" ||
  Object.entries(TYPES).some(
    ([name, className]) => name === type.toLowerCase() && entry.class.includes(className),
  );

type Matches = (entry: Record<string, unknown>, readable: string[]) => boolean;

/** Supports `eq`, `co`, `and`, `or`, `not` and parentheses. `and` and `or` need parentheses to mix. */
function parseFilter(filter: string): Matches {
  const tokens = filter.match(/"(?:[^"\\]|\\.)*"|[()]|[^\s()"]+/g) ?? [];
  const attributes = tokens.filter((_token, index) => /^(?:eq|co)$/.test(tokens[index + 1] ?? ""));
  const one = (): Matches => {
    const token = tokens.shift() ?? "";
    if (token === "not") {
      const inner = one();
      return (entry, readable) => !inner(entry, readable);
    }
    if (token === "(") {
      const inner = all();
      expectToken(tokens.shift(), ")");
      return inner;
    }
    const operator = tokens.shift();
    const wanted = String(JSON.parse(tokens.shift() ?? "")).toLowerCase();
    return (entry) =>
      [entry[token]].flat().some((value) => {
        const text = typeof value === "string" ? value.toLowerCase() : "";
        return operator === "co" ? text.includes(wanted) : text === wanted;
      });
  };
  const all = (): Matches => {
    let result = one();
    while (tokens[0] === "and" || tokens[0] === "or") {
      const operator = tokens.shift();
      const [left, right] = [result, one()];
      result = (entry, readable) =>
        operator === "and"
          ? left(entry, readable) && right(entry, readable)
          : left(entry, readable) || right(entry, readable);
    }
    return result;
  };
  if (tokens.length === 0) {
    return () => true;
  }
  const matches = all();
  expectToken(tokens.shift(), undefined);
  // An entry never matches if the user can't read everything that the filter uses.
  return (entry, readable) =>
    attributes.every((name) => readable.includes(name)) && matches(entry, readable);
}

function expectToken(token: string | undefined, expected: string | undefined): void {
  if (token !== expected) {
    throw new Error(`Unexpected ${token} in a filter`);
  }
}
