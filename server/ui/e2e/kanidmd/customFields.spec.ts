import type { Browser, Page } from "@playwright/test";
import type { Accounts } from "../../dev/accounts.ts";
import { CLIENT_ORIGIN, type Login } from "../../dev/settings.ts";
import { expect, logins, test, uniqueName } from "./accounts.ts";
import { button, field, heading, signIn, unlock } from "./pages.ts";

const main = (page: Page) => page.getByRole("main");
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const rows = (page: Page) => page.getByRole("rowheader").getByRole("link");
/** The value next to a label. */
const detail = (page: Page, name: string) =>
  page
    .locator("dl > div", { has: page.getByRole("term").getByText(name, { exact: true }) })
    .getByRole("definition");
const saved = (page: Page, text: string) =>
  expect(page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) })).toBeVisible();

const WHO = "Who can see and change it";
const OWN = "On people's own profiles";
const SCHEMA = "idm_schema_admins";
const ACCESS = "idm_access_control_admins";

/** Create a person who is in these groups. `accounts` has to be able to change the groups. */
async function createIn(accounts: Accounts, administrator: Accounts, ...groups: string[]) {
  const user = await accounts.createWithPassword(uniqueName(), "Synthetic Administrator");
  for (const group of groups) {
    await (group === SCHEMA || group === ACCESS ? administrator : accounts).addToGroup(user, group);
  }
  return user;
}

/** A browser of somebody else, who has signed in. */
async function openAs(browser: Browser, user: Login): Promise<Page> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await signIn(page, user);
  return page;
}

test("add a custom field, and change who can use it", async ({
  page,
  accounts,
  administrator,
  browser,
}) => {
  // Three people sign in and unlock editing.
  test.slow();
  const user = await createIn(accounts, administrator, SCHEMA, ACCESS);
  const helper = await createIn(accounts, administrator, "idm_service_desk");
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  const team = uniqueName();
  await accounts.createGroup(team, [helper.username]);
  // Fields can't be removed, so another run can have left some.
  const id = team.slice(-12);
  const [desk, seat, name] = [`Desk ${id}`, `Seat ${id}`, `ext_desk_${id}`];

  await signIn(page, user);
  await link(page, "Custom fields").click();
  await button(page, "New field").click();
  await unlock(page, user);
  await field(page, "Label").fill(desk);
  await expect(field(page, "Name")).toHaveValue(name);
  await field(page, WHO).selectOption(team);
  await field(page, OWN).selectOption("Shown");
  await button(page, "Add field").click();
  await saved(page, "Added");
  await expect(heading(page)).toHaveText(desk);
  await expect(page).toHaveURL(`/ui/custom-fields/${name}`);
  await expect(detail(page, WHO)).toHaveText(team);
  await expect(detail(page, OWN)).toHaveText("Shown");
  await expect(main(page)).not.toContainText("Other access rules");

  await link(page, "Custom fields").first().click();
  await expect(rows(page).filter({ hasText: desk })).toBeVisible();
  await button(page, "New field").click();
  await field(page, "Label").fill(desk);
  await field(page, WHO).selectOption(team);
  await button(page, "Add field").click();
  await expect(page.getByRole("alert")).toHaveText("That name is already in use.");
  await button(page, "Cancel").click();
  await rows(page).filter({ hasText: desk }).click();

  // A member of the group gives somebody else a value.
  const helping = await openAs(browser, helper);
  await link(helping, "People").click();
  await helping.getByRole("searchbox").fill(person.username);
  await expect(rows(helping)).toHaveText(["Synthetic Person"]);
  await rows(helping).click();
  await expect(detail(helping, desk)).toHaveText("None");
  await button(helping, "Edit").click();
  await unlock(helping, helper);
  await field(helping, desk).fill("Room 1");
  await button(helping, "Save").click();
  await saved(helping, "Saved");
  await expect(detail(helping, desk)).toHaveText("Room 1");

  // The person sees it, but can't change it.
  const own = await openAs(browser, person);
  await link(own, "Profile").click();
  await expect(detail(own, desk)).toHaveText("Room 1");
  await button(own, "Edit").click();
  await unlock(own, person);
  await expect(field(own, "Display name")).toBeVisible();
  await expect(field(own, desk)).toHaveCount(0);

  await button(page, "Edit").click();
  await field(page, "Label").fill(seat);
  await field(page, WHO).selectOption("Nobody");
  await field(page, OWN).selectOption("Shown, and they can change it");
  await button(page, "Save").click();
  await saved(page, "Saved");
  await expect(heading(page)).toHaveText(seat);
  await expect(detail(page, WHO)).toHaveText("Nobody");
  await expect(main(page)).not.toContainText("Other access rules");

  await own.reload();
  await expect(detail(own, seat)).toHaveText("Room 1");
  await button(own, "Edit").click();
  await field(own, seat).fill("Room 2");
  await button(own, "Save").click();
  await saved(own, "Saved");
  await expect(detail(own, seat)).toHaveText("Room 2");

  // The group has lost access.
  await helping.reload();
  await expect(heading(helping)).toHaveText("Synthetic Person");
  await expect(main(helping)).toContainText(`${person.username}@localhost`);
  await expect(main(helping)).not.toContainText(id);

  // Only the access changes this time, so the label stays.
  await button(page, "Edit").click();
  await field(page, OWN).selectOption("Hidden");
  await button(page, "Save").click();
  await expect(detail(page, OWN)).toHaveText("Hidden");
  await expect(detail(page, "Label")).toHaveText(seat);
  await own.reload();
  await expect(detail(own, "Username")).toHaveText(person.username);
  await expect(main(own)).not.toContainText(id);
  await helping.context().close();
  await own.context().close();
});

test("whoever manages people doesn't manage custom fields", async ({
  page,
  accounts,
  administrator,
  browser,
}) => {
  const user = await createIn(accounts, administrator, "idm_people_admins");
  await signIn(page, user);
  await expect(link(page, "People")).toBeVisible();
  await expect(link(page, "Custom fields")).toHaveCount(0);
  await page.goto("/ui/custom-fields");
  await expect(main(page)).toContainText("You can't view custom fields");
  await expect(button(page, "New field")).toHaveCount(0);

  // The server refuses it too, with editing unlocked.
  await button(page, "Unlock editing").click();
  await unlock(page, user);
  const name = `ext_${uniqueName()}`;
  const answer = await page.request.post("/scim/v1/PersonField", {
    headers: { Origin: CLIENT_ORIGIN },
    data: { name, label: "Synthetic", access: { group: null, own: "shown" } },
  });
  expect(answer.status()).toBe(403);
  const list = "/scim/v1/PersonField";
  expect(await (await page.request.get(list)).json()).toMatchObject({ publication: null });

  // The built-in administrator can see every field, and this one is not there.
  const other = await openAs(browser, logins().domainAdministrator);
  await expect(link(other, "Custom fields")).toBeVisible();
  const all = await other.request.get(list);
  expect(await all.json()).toMatchObject({
    publication: { state: "ready", canPublish: true, canGrant: true },
  });
  expect(await all.text()).not.toContain(name);
  await other.context().close();
});

test("only one of the two permissions", async ({ page, accounts, administrator, browser }) => {
  const publisher = await createIn(accounts, administrator, SCHEMA);
  await signIn(page, publisher);
  await link(page, "Custom fields").click();
  await expect(heading(page)).toHaveText("Custom fields");
  await expect(page.getByRole("searchbox")).toBeVisible();
  await expect(button(page, "New field")).toHaveCount(0);

  // This one can't read which fields there are.
  const granting = await openAs(browser, await createIn(accounts, administrator, ACCESS));
  await expect(link(granting, "Custom fields")).toHaveCount(0);
  await granting.context().close();
});
