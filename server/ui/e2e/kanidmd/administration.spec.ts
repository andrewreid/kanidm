import type { Page } from "@playwright/test";
import type { Accounts } from "../../dev/accounts.ts";
import { expect, test, uniqueName } from "./accounts.ts";
import { button, field, heading, signIn, unlock } from "./pages.ts";

const main = (page: Page) => page.getByRole("main");
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const search = (page: Page) => page.getByRole("searchbox");
const rows = (page: Page) => page.getByRole("rowheader").getByRole("link");
const tab = async (page: Page, name: string) => {
  await page.getByRole("tab", { name }).click();
  return page.getByRole("tabpanel", { name });
};
const saved = (page: Page, text: string) =>
  expect(page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) })).toBeVisible();

/** Create a person who is in these groups, and sign in as them. */
async function signInAs(page: Page, accounts: Accounts, ...groups: string[]) {
  const user = await accounts.createWithPassword(uniqueName(), "Synthetic Administrator");
  for (const group of groups) {
    await accounts.addToGroup(user, group);
  }
  await signIn(page, user);
  return user;
}

test("manage a person", async ({ page, accounts, browser }) => {
  const user = await signInAs(page, accounts, "idm_people_admins", "idm_group_admins");
  const name = uniqueName();
  await link(page, "People").click();
  await button(page, "New person").click();
  await unlock(page, user);
  await field(page, "Display name").fill("Erin Example");
  await field(page, "Username").fill(user.username);
  await field(page, "Email address").fill(`${name}@example.com`);
  await button(page, "Create").click();
  await expect(page.getByRole("alert")).toHaveText("That name is already in use.");
  await field(page, "Username").fill(name);
  await button(page, "Create").click();
  await expect(heading(page)).toHaveText("Erin Example");
  await expect(main(page)).toContainText(`${name}@localhost`);
  await expect(main(page)).toContainText("Active");

  await button(page, "Edit").click();
  await field(page, "Legal name").fill("Erin Legal");
  await field(page, "Valid until").fill("2020-01-02T03:04");
  await button(page, "Save").click();
  await saved(page, "Saved");
  await expect(main(page)).toContainText("Expired");
  await page.reload();
  await expect(main(page)).toContainText("Erin Legal");
  await button(page, "Edit").click();
  await expect(field(page, "Valid until")).toHaveValue("2020-01-02T03:04");
  await field(page, "Valid until").fill("");
  await button(page, "Save").click();
  await expect(main(page)).toContainText("No end date");

  const group = uniqueName();
  await accounts.createGroup(group);
  const groups = await tab(page, "Groups");
  await expect(link(page, "idm_all_persons")).toBeVisible();
  await button(page, "Add to group").click();
  await field(page, "Group").fill("no_such_group");
  await button(page, "Add").click();
  await expect(page.getByRole("alert")).toHaveText(/^No group has this name\./);
  await field(page, "Group").fill(group.slice(2));
  await page.getByRole("option", { name: group }).click();
  await button(page, "Add").click();
  await expect(groups.getByRole("link", { name: group })).toBeVisible();
  await button(page, `Remove ${group}`).click();
  await button(page, "Remove").click();
  await expect(groups.getByRole("link", { name: group })).toHaveCount(0);

  await tab(page, "Credentials");
  await button(page, "Create reset link").click();
  await button(page, "Create link").click();
  const reset = await page
    .getByRole("dialog")
    .getByText(/\/ui\/reset\?token=/)
    .textContent();
  const other = await browser.newContext({ ignoreHTTPSErrors: true });
  const person = await other.newPage();
  await person.goto(reset ?? "");
  await button(person, "Continue").click();
  await expect(person.getByRole("main")).toContainText("Erin Example");
  await other.close();
  await button(page, "Done").click();

  await link(page, "People").first().click();
  await search(page).fill(name.slice(3).toUpperCase());
  await expect(rows(page)).toHaveText(["Erin Example"]);
  await rows(page).click();
  await button(page, "Delete").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await saved(page, "Moved to the recycle bin");
  await expect(heading(page)).toHaveText("People");
  await page.goBack();
  await expect(heading(page)).toHaveText("Person not found");
});

test("manage a group", async ({ page, accounts }) => {
  const user = await signInAs(page, accounts, "idm_people_admins", "idm_group_admins");
  const person = await accounts.create(uniqueName(), "Synthetic Member");
  const nested = uniqueName();
  await accounts.createGroup(nested);
  const name = uniqueName();
  await link(page, "Groups").click();
  await button(page, "New group").click();
  await unlock(page, user);
  await field(page, "Name").fill(name);
  await field(page, "Description").fill(`About ${name}`);
  await button(page, "Create").click();
  await expect(heading(page)).toHaveText(name);

  await button(page, "Edit").click();
  await field(page, "Managed by").fill("nobody_at_all");
  await button(page, "Save").click();
  await expect(page.getByRole("alert")).toHaveText(/^No person, group or service account/);
  await field(page, "Managed by").fill(user.username);
  await button(page, "Add an address").click();
  await field(page, "Email address 1").fill(`${name}@example.com`);
  await button(page, "Save").click();
  await saved(page, "Saved");
  await expect(link(page, "Synthetic Administrator")).toBeVisible();

  await button(page, "Add member").click();
  await field(page, "Name").fill(person.username.slice(3));
  await page.getByRole("option", { name: "Synthetic Member" }).click();
  await button(page, "Add").click();
  await expect(main(page)).toContainText("1 member added to this group.");
  await expect(link(page, "Synthetic Member")).toBeVisible();
  await button(page, "Add member").click();
  await field(page, "Name").fill("nobody_at_all");
  await button(page, "Add").click();
  await expect(page.getByRole("alert")).toHaveText(/^No person, group or service account/);
  // This group administers the server, so the user can't see it.
  await field(page, "Name").fill("idm_service_desk");
  await button(page, "Add").click();
  await expect(main(page)).toContainText("idm_service_desk@localhost");
  await expect(link(page, "idm_service_desk@localhost")).toHaveCount(0);
  await button(page, "Add member").click();
  await field(page, "Name").fill(nested.slice(2));
  await page.getByRole("option", { name: nested }).click();
  await button(page, "Add").click();
  await expect(link(page, nested)).toBeVisible();
  await button(page, "Remove Synthetic Member").click();
  await button(page, "Remove").click();
  await expect(main(page)).toContainText("2 members added to this group.");
  await expect(link(page, "Synthetic Member")).toHaveCount(0);

  await link(page, "Groups").first().click();
  await search(page).fill(`ABOUT ${name}`);
  await expect(rows(page)).toHaveText([name]);
  await rows(page).click();
  await button(page, "Delete").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(heading(page)).toHaveText("Groups");
});

test("built-in groups", async ({ page, accounts }) => {
  await signInAs(page, accounts, "idm_group_admins");
  await link(page, "Groups").click();
  await expect(heading(page)).toHaveText("Groups");
  await search(page).fill("idm_all_persons");
  await expect(main(page)).toContainText("No matches");
  await page.getByLabel("Show built-in groups").check();
  await rows(page).first().click();
  await expect(main(page)).toContainText("added by the server.");
  await expect(main(page)).toContainText("Built-in group");
  await expect(button(page, "Edit")).toHaveCount(0);
  await expect(button(page, "Add member")).toHaveCount(0);
});

test("the service desk only changes some details", async ({ page, accounts }) => {
  const user = await signInAs(page, accounts, "idm_service_desk");
  const person = await accounts.create(uniqueName(), "Synthetic Customer");
  await expect(link(page, "Groups")).toHaveCount(0);
  await link(page, "People").click();
  await expect(rows(page).first()).toBeVisible();
  await expect(button(page, "New person")).toHaveCount(0);
  await search(page).fill(person.username);
  await expect(rows(page)).toHaveText(["Synthetic Customer"]);
  await rows(page).click();
  await button(page, "Delete").click();
  await unlock(page, user);
  await saved(page, "You don't have permission to delete this person.");
  await expect(button(page, "Delete")).toHaveCount(0);
  await expect(await tab(page, "Groups")).toContainText(
    "You don't have permission to change them.",
  );
  await tab(page, "Credentials");
  await button(page, "Create reset link").click();
  await button(page, "Create link").click();
  await expect(page.getByRole("dialog")).toContainText("/ui/reset?token=");
});

test("people without a role administer nothing", async ({ page, accounts }) => {
  await signInAs(page, accounts);
  await expect(page.getByText("Administration")).toHaveCount(0);
  for (const [path, text] of [
    ["people", "You can't view people"],
    ["groups", "You can't view groups"],
  ]) {
    await page.goto(`/ui/${path}`);
    await expect(main(page)).toContainText(text ?? "");
  }
});
