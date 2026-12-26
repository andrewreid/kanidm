import { randomBytes } from "node:crypto";
import { expect, test, uniqueName } from "./accounts.ts";
import { button, field, signIn, unlock } from "./pages.ts";

test("change the display name", async ({ page, accounts }) => {
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  await accounts.setMail(person, `${person.username}@example.com`);
  await signIn(page, person);
  await page.getByRole("link", { name: "Profile" }).click();
  const main = page.getByRole("main");
  await expect(main).toContainText(`${person.username}@example.com`);
  await main.getByRole("button", { name: "Edit", exact: true }).click();
  await unlock(page, person);

  // By default, people can change their names, but not their addresses.
  await expect(field(page, "Display name")).toHaveValue("Synthetic Person");
  await expect(field(page, "Email address 1")).toHaveCount(0);
  await field(page, "Display name").fill("Renamed Person");
  await button(page, "Save").click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(main).toContainText("Renamed Person");
  await expect(main).toContainText(`${person.username}@example.com`);
});

test("a username that somebody has", async ({ page, accounts }) => {
  const other = await accounts.create(uniqueName(), "Somebody Else");
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  await signIn(page, person);
  await page.goto("/ui/profile");
  await page.getByRole("main").getByRole("button", { name: "Edit", exact: true }).click();
  await unlock(page, person);
  await field(page, "Username").fill(other.username);
  await button(page, "Save").click();
  await expect(page.getByRole("alert")).toHaveText("That name is already in use.");
  await expect(field(page, "Username")).toBeFocused();
  await page.reload();
  await expect(page.getByRole("main")).toContainText(person.username);
});

test("applications", async ({ page, accounts }) => {
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  const other = await accounts.create(uniqueName(), "Somebody Else");
  const add = (displayName: string, user: typeof other) => {
    const name = `app_${randomBytes(6).toString("hex")}`;
    const address = `https://${name.replace("_", "-")}.example/`;
    return accounts.addApplication({ name, displayName, address }, user, ["openid"]);
  };
  await add("Synthetic Wiki", person);
  await add("Synthetic Secret", other);
  await signIn(page, person);
  const link = page.getByRole("main").getByRole("link");
  await expect(link).toHaveCount(1);
  await expect(link).toContainText("Synthetic Wiki");
  await expect(link).toHaveAttribute("href", /^https:\/\/app-[\da-f]{12}\.example\/$/);
});
