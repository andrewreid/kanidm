import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { CLIENT_ORIGIN, LOGIN_FILE, type Login } from "../../dev/settings.ts";
import { expect, returnToPage, test } from "../test.ts";

const heading = (page: Page) => page.getByRole("heading", { level: 1 });

/** Log in through the API as a browser would, until there is a login page. */
async function signIn(page: Page) {
  await page.goto("/ui/");
  await expect(heading(page)).toHaveText("You are signed out");

  const login: Login = JSON.parse(readFileSync(LOGIN_FILE, "utf8"));
  const result = await page.evaluate(async ({ username, password }: Login) => {
    const step = async (body: unknown): Promise<unknown> => {
      const response = await fetch("/v1/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: body }),
      });
      return response.json();
    };
    await step({ init2: { username, issue: "cookie", privileged: false } });
    await step({ begin: "password" });
    return step({ cred: { password } });
  }, login);
  // The token is never in the response.
  expect(result).toMatchObject({ state: { success: "" } });

  await page.reload();
  await expect(heading(page)).toHaveText(/^Welcome, /);
  await expect(page.getByText("idm_admin@localhost")).toBeVisible();
}

async function bearerToken(page: Page) {
  const cookies = await page.context().cookies();
  return cookies.find(({ name }) => name === "bearer")?.value;
}

/** The state of a session, using its token directly. */
async function sessionState(page: Page, token: string) {
  const response = await page.request.get("/v1/session", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const session: { state: string } = await response.json();
  return session.state;
}

test("sign in and out", async ({ page }) => {
  await signIn(page);
  const token = (await bearerToken(page)) ?? "";
  expect(await sessionState(page, token)).toBe("authenticated");

  // Scripts can't read the token.
  const readable = await page.evaluate(() =>
    JSON.stringify([document.cookie, Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
  expect(readable).not.toContain(token);

  await page.getByRole("button", { name: /^Account: / }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(heading(page)).toHaveText("You are signed out");
  await expect(page.getByRole("alert")).toHaveCount(0);

  // The session ended on the server, and not only in this browser.
  expect(await bearerToken(page)).toBeUndefined();
  expect(await sessionState(page, token)).toBe("expired");
  await page.reload();
  await expect(heading(page)).toHaveText("You are signed out");
});

test("session that is ended elsewhere", async ({ page, playwright }) => {
  await signIn(page);
  const token = await bearerToken(page);
  const elsewhere = await playwright.request.newContext({
    baseURL: CLIENT_ORIGIN,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  });
  expect((await elsewhere.post("/v1/logout")).ok()).toBe(true);
  await elsewhere.dispose();

  await page.evaluate(returnToPage);
  await expect(heading(page)).toHaveText("Your session has ended");
});

test("the origin check applies through the development proxy", async ({ page, browser }) => {
  await signIn(page);

  // Another port of the same host is another origin, but the browser sends the cookies to it.
  const context = await browser.newContext({
    storageState: await page.context().storageState(),
    ignoreHTTPSErrors: true,
  });
  const attacker = await context.newPage();
  await attacker.route("https://localhost:9999/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<form method="post" action="${CLIENT_ORIGIN}/v1/logout"><button>Go</button></form>`,
    }),
  );
  await attacker.goto("https://localhost:9999/");
  const answer = attacker.waitForResponse(`${CLIENT_ORIGIN}/v1/logout`);
  await attacker.getByRole("button").click();
  const response = await answer;
  expect((await response.request().allHeaders())["cookie"]).toContain("bearer=");
  expect(response.status()).toBe(403);
  // The answer is from kanidmd and not from Vite.
  expect(response.headers()).toHaveProperty("x-kanidm-opid");
  await context.close();

  await page.reload();
  await expect(heading(page)).toHaveText(/^Welcome, /);
});
