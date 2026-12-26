import type { Locator, Page, Route } from "@playwright/test";
import * as v from "valibot";
import { checkAccessibility, NARROW } from "./accessibility.ts";
import {
  BOB,
  type MockApi,
  OPERATION_ID,
  PASSWORD,
  expect,
  json,
  returnToPage,
  test,
  unlockedSession,
  unreachable,
} from "./api.ts";
import { CAROL, DAVE, EVERYBODY, ROBOT, STAFF, WIKI } from "./directory.ts";

const PATH = `/ui/oauth2-clients/${WIKI.id}`;
const API = `/v1/oauth2/${WIKI.id}/_registration`;
const TAB = "Dynamic registration";
const SCOPE_MAP = "oauth2_rs_scope_map";
const id = (number: number) => `44444444-0000-4000-8000-${String(number).padStart(12, "0")}`;
const REGISTRATION = id(1);
const OTHER_REGISTRATION = id(2);
const GENERATION = id(3);
const REPLICA = id(4);
const OTHER_REPLICA = id(5);
const OBSERVED_AT = 1_800_000_000;

const Cursor = v.strictObject({
  registration: v.string(),
  person: v.string(),
  grant: v.string(),
});
const Query = v.strictObject({
  grants: v.strictObject({
    registration: v.nullable(v.string()),
    person: v.nullable(v.string()),
    include_inactive: v.boolean(),
    after: v.nullable(Cursor),
    limit: v.literal(100),
  }),
});
type Query = v.InferOutput<typeof Query>["grants"];
type Cursor = v.InferOutput<typeof Cursor>;

const cursor = ({ registration, person, grant }: Cursor): Cursor => ({
  registration,
  person,
  grant,
});
const cursorKey = (row: Cursor) => `${row.registration}${row.person}${row.grant}`;
type GrantState = "active" | "pending" | "blocked" | "expired" | "revoked";
const makeGrant = (
  number: number,
  state: GrantState = "active",
  holder = CAROL,
  registration = REGISTRATION,
) => ({
  grant: id(number),
  registration,
  person: holder.id,
  person_name: `${holder.name}@example.com`,
  // A label is unverified text, including when it resembles a link or markup.
  unverified_label: "<Example client>",
  scopes: ["openid"],
  state,
  authorised_at: OBSERVED_AT - 30,
  issued_at: OBSERVED_AT - 20,
  ...(state === "revoked" ? { revoked_at: OBSERVED_AT - 10 } : {}),
  ...(state === "expired" ? { expires_at: OBSERVED_AT - 10 } : {}),
});
type Grant = ReturnType<typeof makeGrant>;
type Policy = {
  allowed_profiles: ("interactive" | "background_dpop")[] | null;
  generation: string;
  scopes: string[];
  eligible: string[];
  eligible_hidden: boolean;
  keys: unknown[];
};

function makePolicy(more: Partial<Policy> = {}): Policy {
  return {
    generation: GENERATION,
    scopes: ["openid"],
    allowed_profiles: ["interactive"],
    eligible: [],
    eligible_hidden: false,
    keys: [],
    ...more,
  };
}

function grantPage(rows: Grant[], query: Query, canRevoke: boolean | undefined) {
  const matching = rows
    .filter((row) => !query.registration || row.registration === query.registration)
    .filter((row) => !query.person || row.person === query.person)
    .filter((row) => query.include_inactive || row.state === "active" || row.state === "pending")
    .toSorted((a, b) => cursorKey(a).localeCompare(cursorKey(b)));
  const registrations = [...Map.groupBy(matching, (row) => row.registration)].map(
    ([registration, grants]) => ({
      registration,
      grants: grants.length,
      people: new Set(grants.map(({ person }) => person)).size,
      ...(canRevoke === undefined ? {} : { can_revoke: canRevoke }),
    }),
  );
  const remaining = matching.filter(
    (row) => !query.after || cursorKey(row) > cursorKey(query.after),
  );
  const grants = remaining.slice(0, query.limit);
  const last = grants.at(-1);
  return {
    replica: REPLICA,
    observed_at: OBSERVED_AT,
    partial: false,
    registrations,
    grants,
    next: last && remaining.length > grants.length ? cursor(last) : null,
  };
}

type Handler = (route: Route) => Promise<void>;
type GrantPage = ReturnType<typeof grantPage>;

/** Independent fixtures for the public Rust wire. State changes only on the scripted response. */
async function mockRegistration(
  page: Page,
  directory: MockApi["directory"],
  available: unknown = true,
) {
  const mock = {
    policy: makePolicy() as Policy | null,
    conflicts: [] as string[],
    grants: [] as Grant[],
    canRevoke: true as boolean | undefined,
    queries: [] as ("status" | Query)[],
    commands: [] as unknown[],
    answerStatus: undefined as Handler | undefined,
    answerGrants: undefined as ((query: Query, result: GrantPage) => Handler) | undefined,
    answerCommand: undefined as ((body: unknown) => Handler) | undefined,
  };
  await page.route("**/v1/self/_administration", (route) =>
    json({
      ...directory.administration,
      custom_field: directory.customFields.administration,
      // Null here means the response omits the additive field (an older daemon).
      ...(available === null ? {} : { dynamic_registration_available: available }),
    })(route),
  );
  await page.route(`**${API}/_query`, async (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    const body: unknown = request.postDataJSON();
    if (body === "status") {
      mock.queries.push(body);
      return (
        mock.answerStatus ??
        json({
          status: {
            policy: mock.policy,
            conflicting_generations: mock.conflicts,
            introspection_requires_authentication: false,
            introspection_credential_configured: false,
          },
        })
      )(route);
    }
    const { grants: query } = v.parse(Query, body);
    mock.queries.push(query);
    const grants = grantPage(mock.grants, query, mock.canRevoke);
    return (mock.answerGrants?.(query, grants) ?? json({ grants }))(route);
  });
  await page.route(`**${API}`, (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    const body: unknown = request.postDataJSON();
    mock.commands.push(body);
    return (mock.answerCommand?.(body) ?? json("accessdenied", 403))(route);
  });
  return mock;
}

const button = (within: Page | Locator, name: string | RegExp) =>
  within.getByRole("button", { name, exact: typeof name === "string" });
const alert = (within: Page | Locator) => within.getByRole("alert");
const reload = (page: Page) => button(page, "Reload dynamic registration");

async function visit(page: Page) {
  await page.goto(PATH);
  await page.getByRole("tab", { name: TAB }).click();
  return page.getByRole("tabpanel", { name: TAB });
}

test.beforeEach(({ api }) => {
  api.directory.administer();
  api.unlock();
});

for (const available of [false, null] as const) {
  test(`hides the dynamic registration tab when installation availability is ${available === null ? "omitted" : "false"}`, async ({
    page,
    api,
  }) => {
    const mock = await mockRegistration(page, api.directory, available);
    await page.goto(PATH);
    await expect(page.getByRole("heading", { name: "Team Wiki" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Access" })).toBeVisible();
    await expect(page.getByRole("tab", { name: TAB })).toHaveCount(0);
    expect(mock.queries).toEqual([]);
    expect(mock.commands).toEqual([]);
  });
}

test("enables a policy with explicit profiles and empty eligibility", async ({ page, api }) => {
  const mock = await mockRegistration(page, api.directory);
  mock.policy = null;
  mock.answerCommand = () => {
    mock.policy = makePolicy({ allowed_profiles: ["interactive", "background_dpop"] });
    return json({ applied: { generation: GENERATION } });
  };
  const panel = await visit(page);
  await expect(panel).toContainText("Dynamic registration is disabled.");
  await button(panel, "Enable dynamic registration").click();
  const dialog = page.getByRole("dialog", { name: "Enable dynamic registration" });
  await expect(dialog).toContainText("nobody can authorise");
  const scopes = dialog.getByLabel("Allowed scopes", { exact: true });
  await scopes.fill("openid");
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: "Interactive" }).check();
  await dialog.getByRole("checkbox", { name: "Background (DPoP)" }).check();
  await button(dialog, "Enable dynamic registration").click();

  await expect(panel).toContainText(
    "Nobody is eligible to authorise dynamically registered clients.",
  );
  await expect(panel).toContainText(GENERATION);
  expect(mock.commands).toEqual([
    {
      enable: {
        allowed_profiles: ["interactive", "background_dpop"],
        scopes: ["openid"],
        eligible: [],
      },
    },
  ]);

  api.lock();
  await page.evaluate(returnToPage);
  await expect(button(page.getByRole("banner"), "Unlock editing")).toBeVisible();
  await expect(panel.getByText("The server confirmed the policy change.")).toHaveCount(0);
});

test("an unknown policy outcome clears only after a successful reload", async ({ page, api }) => {
  const mock = await mockRegistration(page, api.directory);
  mock.policy = null;
  mock.answerCommand = () => unreachable;
  const panel = await visit(page);
  await button(panel, "Enable dynamic registration").click();
  const dialog = page.getByRole("dialog", { name: "Enable dynamic registration" });
  await dialog.getByLabel("Allowed scopes", { exact: true }).fill("openid");
  await dialog.getByRole("checkbox", { name: "Interactive" }).check();
  await button(dialog, "Enable dynamic registration").click();

  const unknown = panel.getByText(/The outcome of the policy change is unknown/);
  await expect(unknown).toBeVisible();
  await expect(reload(page)).toBeEnabled();
  mock.answerStatus = json("backend", 500);
  await reload(page).click();
  await expect(panel.getByText(OPERATION_ID, { exact: true })).toBeVisible();
  await expect(unknown).toBeVisible();

  mock.answerStatus = undefined;
  await reload(page).click();
  await expect(unknown).toHaveCount(0);
  await expect(panel).toContainText("Dynamic registration is disabled.");
  expect(mock.commands).toHaveLength(1);
});

test("unlocking policy editing requires a fresh explicit action", async ({ page, api }) => {
  api.lock();
  api.login.unlockMethod = "password";
  const mock = await mockRegistration(page, api.directory);
  mock.policy = null;
  const panel = await visit(page);
  await expect(panel).toContainText("Dynamic registration is disabled.");
  const enable = button(panel, "Enable dynamic registration");
  await expect(enable).toHaveCount(0);

  await button(panel, "Unlock editing").first().click();
  const unlock = page.getByRole("dialog", { name: "Unlock editing" });
  await unlock.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await button(unlock, "Unlock").click();
  await expect(enable).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Enable dynamic registration" });
  await expect(dialog).toHaveCount(0);
  expect(mock.commands).toEqual([]);

  await enable.click();
  await expect(dialog).toBeVisible();
  expect(mock.commands).toEqual([]);
});

test("a status reload hides policy data when access to it is lost", async ({ page, api }) => {
  const mock = await mockRegistration(page, api.directory);
  const panel = await visit(page);
  await expect(panel).toContainText(GENERATION);
  mock.answerStatus = json("accessdenied", 403);
  await reload(page).click();
  await expect(alert(panel)).toBeVisible();
  await expect(panel.getByText(GENERATION, { exact: true })).toHaveCount(0);
  await expect(button(panel, "Change allowed scopes")).toHaveCount(0);
});

test("adds a dynamic group and removes a visible person without replacing hidden eligibility", async ({
  page,
  api,
}) => {
  const mock = await mockRegistration(page, api.directory);
  mock.policy = makePolicy({ allowed_profiles: null, eligible: [CAROL.id], eligible_hidden: true });
  mock.answerCommand = () => {
    const eligible = mock.commands.length === 1 ? [CAROL.id, EVERYBODY.id] : [EVERYBODY.id];
    mock.policy = makePolicy({ allowed_profiles: null, eligible, eligible_hidden: true });
    return json({ applied: { generation: GENERATION } });
  };
  const panel = await visit(page);
  await expect(panel).toContainText("Historical policy. Its allowed profiles are unknown.");
  await expect(panel).toContainText("Some eligible people or groups are hidden from you.");
  await button(panel, "Add eligible person or group").click();
  const dialog = page.getByRole("dialog", { name: "Add eligible person or group" });
  const principal = dialog.getByLabel("Person or group", { exact: true });
  await principal.fill(ROBOT.name);
  await button(dialog, "Add").click();
  await expect(alert(dialog)).toContainText(`No visible person or group matches ${ROBOT.name}`);
  expect(mock.commands).toEqual([]);

  await principal.fill(`${EVERYBODY.name}@example.com`);
  await button(dialog, "Add").click();
  await expect(button(panel, `Remove ${EVERYBODY.id}`)).toBeVisible();
  await button(panel, `Remove ${CAROL.id}`).click();
  await button(page.getByRole("dialog", { name: "Remove eligibility" }), "Remove").click();
  await expect(button(panel, `Remove ${CAROL.id}`)).toHaveCount(0);
  await expect(panel).toContainText("Some eligible people or groups are hidden from you.");
  expect(mock.commands).toEqual([
    { update_eligible: { generation: GENERATION, add: [EVERYBODY.id], remove: [] } },
    { update_eligible: { generation: GENERATION, add: [], remove: [CAROL.id] } },
  ]);
});

test("respects the parent's effective access for policy controls", async ({ page, api }) => {
  api.directory.changeable = api.directory.changeable.filter(
    (attribute) => attribute !== SCOPE_MAP,
  );
  api.directory.removable = [SCOPE_MAP];
  const mock = await mockRegistration(page, api.directory);
  mock.policy = makePolicy({ eligible: [STAFF.id] });
  const panel = await visit(page);
  await expect(panel).toContainText(GENERATION);
  for (const name of [
    "Change allowed scopes",
    `Disable generation ${GENERATION}`,
    "Add eligible person or group",
    `Remove ${STAFF.id}`,
  ]) {
    await expect(button(panel, name)).toHaveCount(0);
  }
  expect(mock.commands).toEqual([]);
});

for (const status of [400, 403] as const) {
  test(`keeps the policy unchanged after a rejected scope change (${status})`, async ({
    page,
    api,
  }) => {
    const mock = await mockRegistration(page, api.directory);
    mock.answerCommand = () => json(status === 400 ? "invalidvaluestate" : "accessdenied", status);
    const panel = await visit(page);
    await button(panel, "Change allowed scopes").click();
    const dialog = page.getByRole("dialog", { name: "Change allowed scopes" });
    const scopes = dialog.getByLabel("Allowed scopes", { exact: true });
    await expect(scopes).toHaveValue("openid");
    await scopes.fill("wiki:read");
    await button(dialog, "Save").click();
    await expect(alert(page)).toContainText(
      status === 400
        ? "The server rejected this change"
        : "You don't have permission to change this dynamic registration policy",
    );
    if (status === 400) {
      await expect(scopes).toHaveValue("wiki:read");
    }
    expect(mock.commands).toEqual([
      { set_scopes: { generation: GENERATION, scopes: ["wiki:read"] } },
    ]);
    expect(mock.policy?.scopes).toEqual(["openid"]);
  });
}

test("a replaced policy generation cannot receive stale scope edits", async ({ page, api }) => {
  const mock = await mockRegistration(page, api.directory);
  const panel = await visit(page);
  await button(panel, "Change allowed scopes").click();
  const dialog = page.getByRole("dialog", { name: "Change allowed scopes" });
  await dialog.getByLabel("Allowed scopes", { exact: true }).fill("wiki:read");
  const replacement = id(6);
  mock.policy = makePolicy({ generation: replacement, scopes: ["profile"] });
  await button(dialog, "Save").click();

  await expect(dialog).toHaveCount(0);
  await expect(panel).toContainText(replacement);
  await expect(panel).toContainText("profile");
  expect(mock.commands).toEqual([]);
});

const reviewTitle = "Review registration revocation";
const reviewDialog = (page: Page) => page.getByRole("dialog", { name: reviewTitle });
const review = (panel: Locator) => button(panel, "Review revocation");
const confirm = (page: Page) => button(reviewDialog(page), "Revoke reviewed grants");
const refresh = (panel: Locator) => button(panel, "Refresh observations");

test("reviews every page across people and submits exactly the open grants", async ({
  page,
  api,
}) => {
  const mock = await mockRegistration(page, api.directory);
  const initial = Array.from({ length: 100 }, (_, i) =>
    makeGrant(100 + i, i === 0 ? "pending" : "active"),
  );
  const blocked = makeGrant(200, "blocked", DAVE);
  const expired = makeGrant(201, "expired", DAVE);
  const revoked = makeGrant(202, "revoked", DAVE);
  const unrelated = makeGrant(203, "active", DAVE, OTHER_REGISTRATION);
  mock.grants = [...initial, blocked, expired, revoked, unrelated];
  mock.answerGrants = (query, grants) =>
    json({ grants: { ...grants, observed_at: query.after ? OBSERVED_AT + 1 : OBSERVED_AT } });
  const reviewed = [...initial, blocked].map(({ grant }) => grant).toSorted();
  mock.answerCommand = (body) => {
    expect(body).toEqual({ revoke_registration: { registration: REGISTRATION, reviewed } });
    mock.grants = [expired, revoked, unrelated];
    return json({ revoked: { grants: reviewed.length, observed_at: OBSERVED_AT } });
  };

  const panel = await visit(page);
  await panel.getByLabel("Person UUID", { exact: true }).fill(CAROL.id);
  await button(panel, "Apply filters").click();
  await expect
    .poll(() => mock.queries)
    .toContainEqual({
      registration: null,
      person: CAROL.id,
      include_inactive: false,
      after: null,
      limit: 100,
    });
  await expect(panel.getByText(OTHER_REGISTRATION, { exact: true })).toHaveCount(0);
  const beforeReview = mock.queries.length;
  await review(panel).click();
  const dialog = reviewDialog(page);
  await expect(dialog).toContainText("Open grants: 101");
  await expect(dialog).toContainText("People: 2");
  await expect(dialog).toContainText("People can still consent");
  await expect(dialog).toContainText(WIKI.id);
  await expect(dialog).toContainText(REGISTRATION);
  await expect(dialog).toContainText(blocked.grant);
  await expect(dialog).toContainText("Blocked");
  await expect(dialog).not.toContainText(expired.grant);
  await expect(dialog).not.toContainText(revoked.grant);
  await expect(dialog).not.toContainText(unrelated.grant);
  const last = initial.at(-1);
  if (!last) {
    throw new Error("Missing cursor grant");
  }
  const reviewQueries = mock.queries
    .slice(beforeReview)
    .filter((query) => query !== "status" && query.registration === REGISTRATION);
  const allAtFirstPage = {
    registration: REGISTRATION,
    person: null,
    include_inactive: true,
    after: null,
    limit: 100,
  };
  expect(reviewQueries).toEqual([allAtFirstPage, { ...allAtFirstPage, after: cursor(last) }]);
  await confirm(page).click();

  const result = page.getByRole("dialog", { name: "Revocation result" });
  await expect(result).toContainText("The server revoked 101 grants.");
  await expect(result.getByText(OPERATION_ID, { exact: true })).toBeVisible();
  await button(result, "Done").click();
  await expect(panel.getByText(/^No active or pending grants match these filters/)).toBeVisible();
  expect(mock.commands).toEqual([
    { revoke_registration: { registration: REGISTRATION, reviewed } },
  ]);
});

test("reveals a blocked-only registration with the history filter and restores focus on a phone", async ({
  page,
  api,
}) => {
  await page.setViewportSize(NARROW);
  const mock = await mockRegistration(page, api.directory);
  mock.grants = [makeGrant(100, "blocked")];
  const panel = await visit(page);
  await expect(panel.getByText(/^No active or pending grants match these filters/)).toBeVisible();
  await panel.getByLabel("Include blocked, expired and revoked", { exact: true }).check();
  await button(panel, "Apply filters").click();
  await expect(panel.getByText(REGISTRATION, { exact: true })).toBeVisible();
  await button(panel, "Show grants").click();
  await expect(panel).toContainText("Latest token issuance");
  await expect(panel).toContainText("Blocked");
  await expect(panel.getByText("<Example client>", { exact: true }).first()).toBeVisible();
  await checkAccessibility(page);

  await review(panel).focus();
  await page.keyboard.press("Enter");
  const dialog = reviewDialog(page);
  await expect(dialog).toBeVisible();
  await expect(confirm(page)).toBeEnabled();
  await expect
    .poll(() => dialog.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  await checkAccessibility(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(review(panel)).toBeFocused();
  expect(mock.commands).toEqual([]);
});

for (const canRevoke of [false, undefined]) {
  test(`shows a partial inventory without a review action when authority is ${canRevoke === undefined ? "omitted" : "false"}`, async ({
    page,
    api,
  }) => {
    const mock = await mockRegistration(page, api.directory);
    mock.grants = [makeGrant(100)];
    mock.canRevoke = canRevoke;
    mock.answerGrants = (_query, grants) => json({ grants: { ...grants, partial: true } });
    const panel = await visit(page);
    await expect(panel.getByText(REGISTRATION, { exact: true })).toBeVisible();
    await expect(panel).toContainText("Some grants may be hidden by your permissions.");
    await expect(review(panel)).toHaveCount(0);
    expect(mock.commands).toEqual([]);
  });
}

test("a malformed grant page is a failure and can be reloaded", async ({ page, api }) => {
  const mock = await mockRegistration(page, api.directory);
  mock.grants = [makeGrant(100)];
  mock.answerGrants = (_query, grants) => json({ grants: { ...grants, observed_at: "soon" } });
  const panel = await visit(page);
  await expect(alert(panel)).toBeVisible();
  await expect(panel).not.toContainText("No active or pending grants");
  mock.answerGrants = undefined;
  await refresh(panel).click();
  await expect(panel.getByText(REGISTRATION, { exact: true })).toBeVisible();
  await expect(alert(panel)).toHaveCount(0);
  expect(mock.commands).toEqual([]);
});

test("an unavailable status leaves the installation tab visible", async ({ page, api }) => {
  const mock = await mockRegistration(page, api.directory);
  mock.answerStatus = json("nomatchingentries", 404);
  const panel = await visit(page);
  await expect(alert(panel)).toContainText("unavailable");
  await expect(panel).not.toContainText("Dynamic registration is disabled.");
  await expect(button(panel, "Enable dynamic registration")).toHaveCount(0);
  expect(mock.commands).toEqual([]);
});

const driftCases = {
  replica: (grants: GrantPage, _after: Cursor) => ({ ...grants, replica: OTHER_REPLICA }),
  count: (grants: GrantPage, _after: Cursor) => ({
    ...grants,
    registrations: grants.registrations.map((summary) => ({
      ...summary,
      grants: summary.grants + 1,
    })),
  }),
  duplicate: (grants: GrantPage, after: Cursor) => ({
    ...grants,
    grants: [{ ...makeGrant(100), ...after }, ...grants.grants.slice(1)],
  }),
  cursor: (grants: GrantPage, after: Cursor) => ({ ...grants, next: after }),
  partial: (grants: GrantPage, _after: Cursor) => ({ ...grants, partial: true }),
};

for (const [kind, drift] of Object.entries(driftCases)) {
  test(`requires a new review when observations change between pages (${kind})`, async ({
    page,
    api,
  }) => {
    const mock = await mockRegistration(page, api.directory);
    mock.grants = Array.from({ length: 101 }, (_, i) => makeGrant(100 + i));
    mock.answerGrants = (query, grants) =>
      json({ grants: query.include_inactive && query.after ? drift(grants, query.after) : grants });
    const panel = await visit(page);
    await review(panel).click();
    const dialog = reviewDialog(page);
    await expect(alert(dialog)).toContainText("The observations changed during review.");
    await expect(confirm(page)).toHaveCount(0);
    expect(
      mock.queries.filter((query) => query !== "status" && query.include_inactive),
    ).toHaveLength(2);
    expect(mock.commands).toEqual([]);
  });
}

test("a stale exact-set write requires a complete new review before retrying", async ({
  page,
  api,
}) => {
  const mock = await mockRegistration(page, api.directory);
  const first = makeGrant(100);
  const added = makeGrant(101, "blocked", DAVE);
  mock.grants = [first];
  mock.answerCommand = () => {
    mock.grants = [first, added];
    return json("invalidstate", 409);
  };
  const panel = await visit(page);
  await review(panel).click();
  await expect(reviewDialog(page)).toContainText("Open grants: 1");
  await confirm(page).click();

  await expect(alert(page)).toContainText("The grant set changed.");
  await expect(confirm(page)).toHaveCount(0);
  expect(mock.commands).toEqual([
    { revoke_registration: { registration: REGISTRATION, reviewed: [first.grant] } },
  ]);

  await page.keyboard.press("Escape");
  await refresh(panel).click();
  await review(panel).click();
  await expect(reviewDialog(page)).toContainText("Open grants: 2");
  await expect(reviewDialog(page)).toContainText(added.grant);
  await expect(confirm(page)).toBeEnabled();
  expect(mock.commands).toHaveLength(1);
});

test("a denied revocation refreshes the authority hint and sends no retry", async ({
  page,
  api,
}) => {
  const mock = await mockRegistration(page, api.directory);
  const existing = makeGrant(100);
  mock.grants = [existing];
  mock.answerCommand = () => {
    mock.canRevoke = false;
    return json("accessdenied", 403);
  };
  const panel = await visit(page);
  await review(panel).click();
  await confirm(page).click();
  await expect(alert(page)).toContainText(
    "Your current access does not permit revoking all open grants",
  );
  await expect(confirm(page)).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(review(panel)).toHaveCount(0);
  await expect(panel.getByText(REGISTRATION, { exact: true })).toBeVisible();
  expect(mock.commands).toEqual([
    { revoke_registration: { registration: REGISTRATION, reviewed: [existing.grant] } },
  ]);
});

for (const response of ["network loss", "malformed success"] as const) {
  test(`refreshes observations after ${response} without treating the outcome as confirmed`, async ({
    page,
    api,
  }) => {
    const mock = await mockRegistration(page, api.directory);
    const existing = makeGrant(100);
    mock.grants = [existing];
    mock.answerCommand = () => {
      mock.grants = [{ ...existing, state: "revoked", revoked_at: OBSERVED_AT }];
      return response === "network loss" ? unreachable : json({ revoked: { grants: "one" } });
    };
    const panel = await visit(page);
    await review(panel).click();
    await confirm(page).click();
    await expect(alert(page)).toContainText("The server did not confirm the outcome.");
    await expect(confirm(page)).toHaveCount(0);
    await expect(page.getByText("Revocation result", { exact: true })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await refresh(panel).click();
    await expect(panel.getByText(/^No active or pending grants match these filters/)).toBeVisible();
    await expect(page.getByText("Revocation result", { exact: true })).toHaveCount(0);
    await expect(page.getByText(OPERATION_ID, { exact: true })).toHaveCount(0);
    expect(mock.commands).toEqual([
      { revoke_registration: { registration: REGISTRATION, reviewed: [existing.grant] } },
    ]);
  });
}

test("an emptied later page keeps the receipt and reports only that page as empty", async ({
  page,
  api,
}) => {
  const mock = await mockRegistration(page, api.directory);
  const earlier = Array.from({ length: 100 }, (_, index) => makeGrant(100 + index));
  const last = makeGrant(200, "active", DAVE, OTHER_REGISTRATION);
  mock.grants = [...earlier, last];
  mock.answerCommand = () => {
    mock.grants = earlier;
    mock.answerStatus = json("accessdenied", 403);
    return json({ revoked: { grants: 1, observed_at: OBSERVED_AT } });
  };

  const panel = await visit(page);
  await button(panel, "Next page").click();
  await expect(panel.getByText(OTHER_REGISTRATION, { exact: true })).toBeVisible();
  await review(panel).click();
  await confirm(page).click();
  const receipt = page.getByRole("dialog", { name: "Revocation result" });
  await expect(receipt).toContainText("The server revoked 1 grant.");
  await expect(page.getByText("No grants remain on this page.", { exact: false })).toBeAttached();
  await expect(receipt).toBeVisible();
  await button(receipt, "Done").click();
  await expect(panel.getByText("No grants remain on this page.", { exact: false })).toBeVisible();
  await button(panel, "Previous page").click();
  await expect(panel.getByText(REGISTRATION, { exact: true })).toBeVisible();
});

test("locking discards the review and unlocking sends no revocation", async ({ page, api }) => {
  const mock = await mockRegistration(page, api.directory);
  mock.grants = [makeGrant(100)];
  api.login.unlockMethod = "password";
  const panel = await visit(page);
  await review(panel).click();
  await expect(confirm(page)).toBeEnabled();

  api.lock();
  await page.evaluate(returnToPage);
  await expect(reviewDialog(page)).toHaveCount(0);
  await button(page.getByRole("banner"), "Unlock editing").click();
  const unlock = page.getByRole("dialog", { name: "Unlock editing" });
  await unlock.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await button(unlock, "Unlock").click();
  await expect(page.getByRole("timer")).toBeVisible();
  await expect(reviewDialog(page)).toHaveCount(0);
  await expect(review(panel)).toBeVisible();
  expect(mock.commands).toEqual([]);
});

for (const result of ["confirmed", "unknown"] as const) {
  test(`retains the ${result} revocation outcome if editing locks while the command is pending`, async ({
    page,
    api,
  }) => {
    const mock = await mockRegistration(page, api.directory);
    const grant = makeGrant(100);
    mock.grants = [grant];
    api.login.unlockMethod = "password";
    const pending = Promise.withResolvers<void>();
    mock.answerCommand = () => async (route) => {
      await pending.promise;
      mock.grants = [];
      return result === "confirmed"
        ? json({ revoked: { grants: 1, observed_at: OBSERVED_AT } })(route)
        : unreachable(route);
    };
    const panel = await visit(page);
    await review(panel).click();
    await confirm(page).click();
    try {
      await expect.poll(() => mock.commands.length).toBe(1);
      api.lock();
      await page.evaluate(returnToPage);
      await expect(reviewDialog(page)).toHaveCount(0);
      await expect(button(page.getByRole("banner"), "Unlock editing")).toBeVisible();
      await expect(panel.getByText(/Waiting for the server to confirm/)).toBeVisible();
    } finally {
      pending.resolve();
    }
    if (result === "confirmed") {
      await expect(panel.getByText("The server revoked 1 grant.")).toBeVisible();
      await expect(panel.getByText(OPERATION_ID, { exact: true })).toBeVisible();
      mock.grants = [makeGrant(101)];
      await button(page.getByRole("banner"), "Unlock editing").click();
      const unlock = page.getByRole("dialog", { name: "Unlock editing" });
      await unlock.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await button(unlock, "Unlock").click();
      await expect(review(panel)).toBeDisabled();
      await expect(panel.getByText(OPERATION_ID, { exact: true })).toBeVisible();
      await button(panel, "Dismiss revocation result").click();
      await expect(review(panel)).toBeEnabled();
    } else {
      await expect(panel.getByText(/The server did not confirm the outcome/)).toBeVisible();
      await expect(panel.getByText(OPERATION_ID, { exact: true })).toHaveCount(0);

      api.session = json({ ...BOB, privilege: unlockedSession().privilege });
      await page.evaluate(returnToPage);
      await expect(page.getByText(BOB.spn, { exact: true })).toBeAttached();
      await page.getByRole("tab", { name: TAB }).click();
      await expect(button(panel, "Dismiss revocation result")).toHaveCount(0);
    }
    await expect(panel.getByText(grant.grant, { exact: true })).toHaveCount(0);
    expect(mock.commands).toEqual([
      { revoke_registration: { registration: REGISTRATION, reviewed: [grant.grant] } },
    ]);
  });
}

test("switching accounts discards the review and uses the new account's grants", async ({
  page,
  api,
}) => {
  const mock = await mockRegistration(page, api.directory);
  const previous = makeGrant(100);
  const current = makeGrant(101, "active", DAVE, OTHER_REGISTRATION);
  mock.grants = [previous];
  const panel = await visit(page);
  await review(panel).click();
  await expect(reviewDialog(page)).toContainText(previous.grant);
  await expect(confirm(page)).toBeEnabled();

  mock.grants = [current];
  // Keep the replacement account elevated to isolate the account check from the lock check.
  api.session = json({ ...BOB, privilege: unlockedSession().privilege });
  await page.evaluate(returnToPage);
  await expect(page.getByText(BOB.spn, { exact: true })).toBeAttached();
  await expect(reviewDialog(page)).toHaveCount(0);
  const tab = page.getByRole("tab", { name: TAB });
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(panel.getByText(OTHER_REGISTRATION, { exact: true })).toBeVisible();
  await expect(panel.getByText(REGISTRATION, { exact: true })).toHaveCount(0);
  expect(mock.commands).toEqual([]);
});

test("reload discards a completed review", async ({ page, api }) => {
  const mock = await mockRegistration(page, api.directory);
  mock.grants = [makeGrant(100)];
  const panel = await visit(page);
  await review(panel).click();
  await expect(confirm(page)).toBeEnabled();
  await page.reload();
  await page.getByRole("tab", { name: TAB }).click();
  await expect(reviewDialog(page)).toHaveCount(0);
  await expect(review(panel)).toBeVisible();
  const beforeReload = mock.queries.length;
  await reload(page).click();
  await expect.poll(() => mock.queries.slice(beforeReload)).toContain("status");
  await expect
    .poll(() => mock.queries.slice(beforeReload).some((query) => query !== "status"))
    .toBe(true);
  await expect(review(panel)).toBeVisible();
  expect(mock.commands).toEqual([]);
});
