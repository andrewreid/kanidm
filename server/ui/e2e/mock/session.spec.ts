import type { Page } from "@playwright/test";
import { ALICE, OPERATION_ID, expect, json, returnToPage, test, unreachable } from "./api.ts";

const heading = (page: Page) => page.getByRole("heading", { level: 1 });

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Account: Alice" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}

test("loading, then authenticated", async ({ page, api }) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  api.session = async (route) => {
    await promise;
    await json(ALICE)(route);
  };
  await page.goto("/ui/");
  await expect(page.getByRole("status")).toHaveText("Loading…");
  await expect(page.getByRole("navigation")).toHaveCount(0);

  resolve();
  await expect(heading(page)).toHaveText("Welcome, Alice");
  await expect(page).toHaveTitle("Welcome, Alice – Example");
  await expect(page.getByText("alice@example.com")).toBeVisible();
  await expect(page.getByText("You must confirm your identity first")).toBeVisible();
});

test("privileges and expiry", async ({ page, api }) => {
  api.session = json({ ...ALICE, expires_at: null, privilege: { state: "read_only" } });
  await page.goto("/ui/");
  await expect(page.getByText("Not allowed in this session")).toBeVisible();
  await expect(page.getByText("This session does not expire")).toBeVisible();

  api.session = json({
    ...ALICE,
    privilege: { state: "active", expires_at: "2099-01-01T12:00:00.123456789Z" },
  });
  await page.reload();
  await expect(page.getByText(/Allowed until .*(2099|2098)/)).toBeVisible();
});

test("anonymous", async ({ page, api }) => {
  api.session = json({ state: "anonymous" });
  await page.goto("/ui/credentials");
  await expect(heading(page)).toHaveText("You are signed out");
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page).toHaveURL("/ui/credentials");
});

test("expired", async ({ page, api }) => {
  api.session = json({ state: "expired" });
  await page.goto("/ui/");
  await expect(heading(page)).toHaveText("Your session has ended");
});

test("server unreachable, then available", async ({ page, api }) => {
  api.session = unreachable;
  api.site = unreachable;
  await page.goto("/ui/");
  await expect(heading(page)).toHaveText("The server cannot be reached");

  api.session = json(ALICE);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("server error and unexpected response", async ({ page, api }) => {
  api.session = json("invalidstate", 500);
  await page.goto("/ui/");
  await expect(heading(page)).toHaveText("Something went wrong");
  await expect(page.getByText("(status 500)")).toBeVisible();
  await expect(page.getByText(OPERATION_ID)).toBeVisible();

  // This must not be treated as signed out.
  api.session = json({ state: "unknown" });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("does not understand")).toBeVisible();
  await expect(page.getByText(OPERATION_ID)).toBeVisible();
});

test("sign out", async ({ page }) => {
  await page.goto("/ui/");
  await signOut(page);
  await expect(heading(page)).toHaveText("You are signed out");
  await expect(heading(page)).toBeFocused();
  await expect(page.getByText("alice@example.com")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("sign out without an answer", async ({ page, api }) => {
  const logout = api.logout;
  api.logout = unreachable;
  await page.goto("/ui/");
  await signOut(page);
  await expect(page.getByRole("alert")).toContainText("you may still be signed in");
  await expect(heading(page)).toHaveText("Welcome, Alice");

  api.logout = logout;
  await signOut(page);
  await expect(heading(page)).toHaveText("You are signed out");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("sign out that succeeds without an answer", async ({ page, api }) => {
  api.logout = async (route) => {
    api.session = json({ state: "anonymous" });
    await unreachable(route);
  };
  await page.goto("/ui/");
  await signOut(page);
  await expect(heading(page)).toHaveText("You are signed out");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("sign out that clears the cookies but fails", async ({ page, api }) => {
  api.logout = async (route) => {
    api.session = json({ state: "anonymous" });
    await json("invalidstate", 500)(route);
  };
  await page.goto("/ui/");
  await signOut(page);
  await expect(heading(page)).toHaveText("You are signed out");
  await expect(page.getByRole("alert")).toContainText("could not confirm that your session ended");

  api.session = json(ALICE);
  await page.evaluate(returnToPage);
  await expect(heading(page)).toHaveText("Welcome, Alice");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("session that ends while the page is open", async ({ page, api }) => {
  await page.goto("/ui/credentials");
  await expect(heading(page)).toHaveText("Credentials");

  api.session = json({ state: "expired" });
  await page.evaluate(returnToPage);
  await expect(heading(page)).toHaveText("Your session has ended");
  await expect(heading(page)).toBeFocused();

  // For example, after signing in again in another tab.
  api.session = json(ALICE);
  await page.evaluate(returnToPage);
  await expect(heading(page)).toHaveText("Credentials");
});

test("session that expires while the page is open", async ({ page, api }) => {
  const expiry = Date.now() + 2000;
  api.session = (route) =>
    json(
      Date.now() < expiry
        ? { ...ALICE, expires_at: new Date(expiry).toISOString() }
        : { state: "expired" },
    )(route);
  await page.goto("/ui/");
  await expect(heading(page)).toHaveText("Welcome, Alice");
  await expect(heading(page)).toHaveText("Your session has ended");
});

test("another account signs in while the page is open", async ({ page, api }) => {
  await page.goto("/ui/");
  await expect(heading(page)).toHaveText("Welcome, Alice");
  api.session = json({
    ...ALICE,
    uuid: "11111111-2222-4333-8444-666666666666",
    display_name: "Bob",
    ui_hints: [],
  });
  await page.evaluate(returnToPage);
  await expect(heading(page)).toHaveText("Welcome, Bob");
  await expect(page.getByRole("link", { name: "Credentials" })).toHaveCount(0);
});

test("connection lost while the page is open", async ({ page, api }) => {
  await page.goto("/ui/");
  await expect(heading(page)).toHaveText("Welcome, Alice");
  api.session = unreachable;
  await page.evaluate(returnToPage);
  await expect(page.getByRole("alert")).toContainText("may be out of date");
  await expect(heading(page)).toHaveText("Welcome, Alice");

  api.session = json(ALICE);
  await page.evaluate(returnToPage);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
