import type { Page } from "@playwright/test";
import { expect, json, test as base, returnToPage } from "./api.ts";
import { checkAccessibility } from "./accessibility.ts";
import { ADMINS, CAROL, DAVE, EVERYBODY, ROBOT, STAFF, group, person } from "./directory.ts";

/** The user can manage people and groups, and has unlocked editing. */
const test = base.extend<{ admin: void }>({
  admin: [
    async ({ api }, use) => {
      api.directory.administer();
      api.unlock();
      await use();
    },
    { auto: true },
  ],
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const main = (page: Page) => page.getByRole("main");
const alert = (page: Page) => page.getByRole("alert");
const members = (page: Page) => main(page).getByRole("listitem");
const rows = (page: Page) => page.getByRole("rowheader").getByRole("link");
const details = (page: Page) => page.getByRole("definition");
const PATH = `/ui/groups/${STAFF.id}`;

test("list", async ({ page, api }) => {
  api.directory.entries.push(group(14, "visitors"));
  await page.goto("/ui/groups");
  await expect(page.getByRole("row")).toHaveText([
    "NameDescriptionManaged by",
    "staffEverybody at workcarol",
    "visitorsNoneNone",
  ]);
  await page.getByLabel("Show built-in groups").check();
  await expect(rows(page)).toHaveText([EVERYBODY.name, ADMINS.name, "staff", "visitors"]);
  await expect(page.getByRole("row").nth(1)).toContainText("Built-in");
  await page.getByRole("searchbox").fill("builtin people");
  await expect(rows(page)).toHaveText([ADMINS.name]);
  await page.getByLabel("Show built-in groups").uncheck();
  await expect(main(page)).toContainText("No matches");
  await page.getByRole("searchbox").fill("WORK");
  await expect(rows(page)).toHaveText(["staff"]);
  expect(api.directory.filters.at(-1)).toBe(
    'not (class eq "builtin") and (name co "WORK" or description co "WORK")',
  );
});

test("create", async ({ page, api }) => {
  await page.goto("/ui/groups");
  await button(page, "New group").click();
  await field(page, "Name").fill("staff");
  await button(page, "Create").click();
  await expect(alert(page)).toHaveText("That name is already in use.");
  await field(page, "Name").fill("visitors");
  await button(page, "Create").click();
  await expect(heading(page)).toHaveText("visitors");
  expect(api.directory.changes.at(-1)).toEqual(["POST", "/scim/v1/Group", { name: "visitors" }]);
  await expect(main(page)).toContainText("0 members added to this group.");
  await expect(main(page)).toContainText("No direct members yet.");
});

test("change details", async ({ page, api }) => {
  await page.goto(PATH);
  await expect(details(page)).toHaveText([
    "staff",
    "Everybody at work",
    "None",
    "Carol Jones",
    STAFF.id,
  ]);
  await button(page, "Edit").click();
  await expect(field(page, "Name")).toBeFocused();
  await field(page, "Description").fill("");
  await field(page, "Managed by").fill("nobody");
  await button(page, "Save").click();
  await expect(alert(page)).toHaveText(/^No person, group or service account has this name\./);
  await expect(field(page, "Managed by")).toBeFocused();

  await field(page, "Managed by").fill("smith");
  await page.getByRole("option", { name: "Dave Smith dave" }).click();
  await expect(field(page, "Managed by")).toHaveValue("dave");
  await button(page, "Add an address").click();
  await field(page, "Email address 1").fill("staff@example.com");
  await button(page, "Save").click();
  await expect(details(page)).toHaveText([
    "staff",
    "None",
    "staff@example.com",
    "Dave Smith",
    STAFF.id,
  ]);
  expect(api.directory.changes.at(-1)?.[2]).toEqual({
    id: STAFF.id,
    extAccessCheck: true,
    description: null,
    entry_managed_by: "dave",
    mail: [{ value: "staff@example.com", primary: true }],
  });
  await link(page, "Dave Smith").first().click();
  await expect(page).toHaveURL(`/ui/people/${DAVE.id}`);
});

test("members", async ({ page, api }) => {
  await page.goto(PATH);
  await expect(main(page)).toContainText("2 members added to this group.");
  await expect(members(page)).toHaveText(["Carol JonescarolRemove", "Dave SmithdaveRemove"]);

  await button(page, "Add member").click();
  await field(page, "Name").fill("rob");
  await expect(page.getByRole("option")).toHaveText("Robotrobot");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(field(page, "Name")).toHaveValue("robot");
  await page.keyboard.press("Enter");
  await expect(members(page)).toHaveText([/^Carol/, /^Dave/, "RobotrobotService accountRemove"]);
  expect(api.directory.changes.at(-1)).toEqual([
    "POST",
    `/v1/group/${STAFF.id}/_attr/member`,
    ["robot"],
  ]);
  await expect(link(page, "Robot")).toHaveAttribute("href", `/ui/service-accounts/${ROBOT.id}`);

  await button(page, "Add member").click();
  // Those that are in the group already are not suggested, but the user can enter any name.
  await field(page, "Name").fill("carol");
  await expect(page.getByRole("option")).toHaveCount(0);
  await expect(field(page, "Name")).toHaveAttribute("aria-expanded", "false");
  // Escape closes the suggestions first, and then the dialog.
  await field(page, "Name").fill("adm");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button(page, "Add member").click();
  await field(page, "Name").fill("nobody");
  await button(page, "Add").click();
  await expect(alert(page)).toHaveText(/^No person, group or service account has this name\./);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await button(page, "Remove Dave Smith").click();
  api.directory.answers.push(json("accessdenied", 403));
  await button(page, "Remove").click();
  await expect(alert(page)).toHaveText(
    "You don't have permission to change the members of this group. Nothing was changed.",
  );
  await button(page, "Remove").click();
  await expect(members(page)).toHaveCount(2);
  // The button that had the focus is gone.
  await expect(page.getByRole("heading", { name: "Members" })).toBeFocused();
  expect(api.directory.changes.at(-1)).toEqual([
    "DELETE",
    `/v1/group/${STAFF.id}/_attr/member`,
    [DAVE.id],
  ]);
});

test("many members", async ({ page, api }) => {
  const people = Array.from({ length: 30 }, (_, index) =>
    person(100 + index, `p${100 + index}`, `Person ${100 + index}`),
  );
  api.directory.entries.push(...people);
  Object.assign(api.directory.entries.find(({ id }) => id === STAFF.id) ?? {}, {
    member: people.map(({ id }) => id),
  });
  await page.goto(PATH);
  await expect(members(page)).toHaveCount(20);
  await expect(main(page)).toContainText("20 of 30");
  await button(page, "Show more").click();
  await expect(members(page)).toHaveCount(30);
  await expect(members(page).nth(20)).toBeFocused();
  await page.getByRole("searchbox", { name: "Search members" }).fill("person 12");
  await expect(members(page)).toHaveCount(10);
  await page.getByRole("searchbox").fill("nobody");
  await expect(main(page)).toContainText('No members match "nobody".');

  // The search stays while it hides some members, even if there are few by now.
  await page.getByRole("searchbox").fill("person 12");
  Object.assign(api.directory.entries.find(({ id }) => id === STAFF.id) ?? {}, {
    member: people.slice(10).map(({ id }) => id),
  });
  api.unlock();
  await page.evaluate(returnToPage);
  await expect(main(page)).toContainText("20 members added to this group.");
  await page.getByRole("searchbox").fill("");
  await expect(members(page)).toHaveCount(20);
  await expect(page.getByRole("searchbox")).toBeFocused();
});

test("members that the user can't see", async ({ page, api }) => {
  // The server only returns their names, with the group.
  api.directory.list = json({ schemas: [], totalResults: 0, resources: [] });
  await page.goto(PATH);
  await expect(members(page)).toHaveText(["carol@example.comRemove", "dave@example.comRemove"]);
  await expect(details(page).nth(3)).toHaveText("carol@example.com");
  await expect(main(page).getByRole("link")).toHaveCount(0);

  // They still show if the rest does not load.
  api.directory.list = json("databaseerror", 500);
  await page.reload();
  await expect(members(page)).toHaveCount(2);
});

test("built-in groups", async ({ page }) => {
  await page.goto(`/ui/groups/${ADMINS.id}`);
  await expect(main(page)).toContainText("Built-in group");
  await expect(main(page)).toContainText("You can still manage its members.");
  await expect(button(page, "Edit")).toHaveCount(0);
  await expect(button(page, "Delete")).toHaveCount(0);
  await expect(button(page, "Add member")).toBeVisible();

  await page.goto(`/ui/groups/${EVERYBODY.id}`);
  await expect(main(page)).toContainText("which decides who is in it.");
  await expect(main(page)).toContainText("2 members, added by the server.");
  await expect(main(page).getByRole("button")).toHaveText([""]);
  await expect(button(page, "Copy UUID")).toBeVisible();
});

test("managing only the members", async ({ page, api }) => {
  api.directory.changeable = ["member"];
  api.directory.canDelete = false;
  await page.goto(PATH);
  await expect(main(page)).toContainText("You don't have permission to change these details.");
  await expect(button(page, "Delete")).toHaveCount(0);
  await button(page, "Add member").click();
  await field(page, "Name").fill(ROBOT.name);
  await button(page, "Add").click();
  await expect(members(page)).toHaveCount(3);

  api.directory.changeable = ["description"];
  await page.reload();
  await expect(button(page, "Edit")).toBeVisible();
  await expect(members(page)).toHaveCount(3);
  await expect(button(page, "Add member")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
});

test("delete", async ({ page, api }) => {
  await page.goto(PATH);
  await button(page, "Delete").click();
  const dialog = page.getByRole("dialog", { name: "Delete staff?" });
  await expect(dialog).toContainText("Its members lose any access it gives them.");
  await dialog.getByRole("button", { name: "Delete" }).click();
  // A custom field uses this group.
  await expect(dialog.getByRole("alert")).toHaveText(
    "This group still decides who has access to something, such as a custom field. Choose another group there first. Nothing was deleted.",
  );
  api.directory.customFields.fields = [];
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(heading(page)).toHaveText("Groups");
  await expect(main(page)).toContainText("No groups yet");
  const request = ["DELETE", `/scim/v1/Entry/${STAFF.id}`, null];
  expect(api.directory.changes).toEqual([request, request]);
  await page.goto(PATH);
  await expect(heading(page)).toHaveText("Group not found");
});

for (const theme of ["light", "dark"] as const) {
  test(`accessibility in the ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/ui/groups");
    await page.getByLabel("Show built-in groups").check();
    await expect(rows(page)).toHaveCount(3);
    await checkAccessibility(page);
    await link(page, "staff").click();
    await expect(link(page, CAROL.displayname).first()).toBeVisible();
    await checkAccessibility(page);
    await button(page, "Edit").click();
    await field(page, "Managed by").fill("d");
    await expect(page.getByRole("option").first()).toBeVisible();
    await checkAccessibility(page, { hasSuggestions: true });
  });
}
