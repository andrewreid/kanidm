import { expect, test, uniqueName } from "./accounts.ts";
import { button, enterUsername, field, heading } from "./pages.ts";

test("signing in to another account in another tab", async ({ page, accounts }) => {
  const [first, second] = [
    await accounts.createWithPassword(uniqueName(), "First Person"),
    await accounts.createWithPassword(uniqueName(), "Second Person"),
  ];
  await page.goto("/ui/");
  await enterUsername(page, first.username);
  await field(page, "Password").fill(first.password);

  const tab = await page.context().newPage();
  await tab.goto("/ui/");
  await enterUsername(tab, second.username);
  await expect(field(tab, "Password")).toBeFocused();

  // This password must not reach the other account, which would lock it for a moment.
  await button(page, "Sign in").click();
  await expect(page.getByRole("alert")).toHaveText("Signing in took too long. Start again.");
  await field(tab, "Password").fill(second.password);
  await button(tab, "Sign in").click();
  await expect(heading(tab)).toHaveText("Welcome, Second Person");
});
