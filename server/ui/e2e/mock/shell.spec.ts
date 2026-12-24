import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { ALICE, expect, json, test, unreachable } from "./api.ts";

const NARROW = { width: 320, height: 640 };

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const navigation = (page: Page) => page.getByRole("navigation", { name: "Main menu" });

test("the policy is enforced", async ({ page, problems }) => {
  await page.goto("/ui/");
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = "body { color: red }";
    document.body.append(style);
  });
  await expect.poll(() => problems).toContainEqual(expect.stringContaining("style-src"));
  problems.length = 0;
});

test("navigation", async ({ page }) => {
  await page.goto("/ui/");
  await expect(navigation(page).getByRole("link", { name: "Home" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await navigation(page).getByRole("link", { name: "Credentials" }).click();
  await expect(page).toHaveURL("/ui/credentials");
  await expect(heading(page)).toHaveText("Credentials");
  await expect(heading(page)).toBeFocused();
  await expect(page).toHaveTitle("Credentials – Example");

  await page.reload();
  await expect(heading(page)).toHaveText("Credentials");
  await page.goBack();
  await expect(heading(page)).toHaveText("Welcome, Alice");

  await page.goto("/ui/credentials");
  await navigation(page).getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(/\/ui\/?$/);
  await page.reload();
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("navigation shows only what the session supports", async ({ page, api }) => {
  // Including hints that this client doesn't know.
  api.session = json({ ...ALICE, ui_hints: ["posixaccount", "future"] });
  await page.goto("/ui/");
  await expect(navigation(page).getByRole("link")).toHaveText(["Home"]);
});

test("address without a trailing slash", async ({ page }) => {
  expect((await page.goto("/ui"))?.status()).toBe(200);
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("page not found", async ({ page }) => {
  await page.goto("/ui/missing/page");
  await expect(heading(page)).toHaveText("Page not found");
  await page.getByRole("link", { name: "Go to the home page" }).click();
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("theme", async ({ page }) => {
  const background = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor.replaceAll(" ", ""));
  const choose = async (name: string) => {
    await page.getByRole("button", { name: "Theme" }).click();
    await page.getByRole("menuitemradio", { name }).click();
  };

  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/ui/");
  await expect(heading(page)).toBeVisible();
  const light = await background();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(background).not.toBe(light);
  const dark = await background();

  await choose("Light");
  await expect.poll(background).toBe(light);
  await page.reload();
  await expect(heading(page)).toBeVisible();
  expect(await background()).toBe(light);

  await page.emulateMedia({ colorScheme: "light" });
  await choose("Dark");
  await expect.poll(background).toBe(dark);
  await choose("System");
  await expect.poll(background).toBe(light);

  // The theme is all that the client stores.
  expect(
    await page.evaluate(() =>
      [localStorage, sessionStorage].flatMap((storage) => Object.keys(storage)),
    ),
  ).toEqual(["kanidm-theme"]);
});

test("keyboard", async ({ page }) => {
  await page.goto("/ui/");
  await expect(heading(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();

  const account = page.getByRole("button", { name: "Account: Alice" });
  await account.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("You are signed out");
});

test("navigation on a narrow screen", async ({ page }) => {
  await page.setViewportSize(NARROW);
  await page.goto("/ui/");
  await expect(navigation(page)).toBeHidden();

  const button = page.getByRole("button", { name: "Open navigation" });
  await button.press("Enter");
  await expect(page.getByRole("dialog", { name: "Main menu" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toBeFocused();

  await button.press("Enter");
  await page.getByRole("dialog").getByRole("link", { name: "Credentials" }).press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(heading(page)).toHaveText("Credentials");
  await expect(heading(page)).toBeFocused();
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`accessibility in the ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    async function check(page: Page) {
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);

      // Everything fits on a narrow screen.
      await page.setViewportSize(NARROW);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(NARROW.width);
    }

    test("home", async ({ page, api }) => {
      const long = "a-very-long-name-without-any-spaces".repeat(4);
      api.session = json({ ...ALICE, display_name: long, spn: `${long}@example.com` });
      await page.goto("/ui/");
      await expect(heading(page)).toBeVisible();
      await check(page);
    });

    test("menus", async ({ page }) => {
      await page.goto("/ui/");
      await page.getByRole("button", { name: "Account: Alice" }).click();
      await expect(page.getByRole("menu")).toBeVisible();
      await check(page);
    });

    test("signed out", async ({ page, api }) => {
      api.session = json({ state: "expired" });
      await page.goto("/ui/");
      await expect(heading(page)).toBeVisible();
      await check(page);
    });

    test("server unreachable", async ({ page, api }) => {
      api.session = unreachable;
      await page.goto("/ui/");
      await expect(heading(page)).toBeVisible();
      await check(page);
    });

    test("failed to sign out", async ({ page, api }) => {
      api.logout = unreachable;
      await page.goto("/ui/");
      await page.getByRole("button", { name: "Account: Alice" }).click();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await check(page);
    });
  });
}
