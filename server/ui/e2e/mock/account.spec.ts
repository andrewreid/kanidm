import type { Page } from "@playwright/test";
import { ALICE, SITE, expect, expectSignedIn, json, test, unreachable } from "./api.ts";
import { checkAccessibility } from "./accessibility.ts";
import { INTENT_CODE } from "./credentials.ts";

/** The pages for people who can't sign in. */

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const alert = (page: Page) => page.getByRole("alert");

const SOLUTION = { timestamp_hex: "0000000000000000", solution_hex: expect.any(String) };
const LINKS = {
  reset: `/ui/reset?token=${INTENT_CODE}`,
  revoke: `/ui/revoke?token=${INTENT_CODE}`,
  verify: `/ui/signup/verify?token=${INTENT_CODE}`,
};

/** The token is not in the address, the history or anything that the browser stores. */
async function expectNoToken(page: Page) {
  expect(page.url()).not.toContain(INTENT_CODE);
  const exposed = await page.evaluate(() =>
    JSON.stringify([
      document.title,
      window.history.state,
      Object.entries(localStorage),
      Object.entries(sessionStorage),
    ]),
  );
  expect(exposed).not.toContain(INTENT_CODE);
}

test.beforeEach(({ api }) => {
  api.session = json({ state: "anonymous" });
  api.site = json({ ...SITE, signup_enabled: true, recovery_enabled: true });
});

test.describe("login page", () => {
  test("links to what the administrator allows", async ({ page, api }) => {
    await page.goto("/ui/login");
    await link(page, "Can't sign in?").click();
    await expect(heading(page)).toHaveText("Recover your account");
    await link(page, "Back to sign in").click();
    await link(page, "Request an account").click();
    await expect(heading(page)).toHaveText("Request an account");

    api.site = json({ ...SITE, recovery_enabled: true });
    await page.goto("/ui/login");
    await expect(link(page, "Can't sign in?")).toBeVisible();
    await expect(link(page, "Request an account")).toHaveCount(0);
    api.site = json(SITE);
    await page.reload();
    await expect(field(page, "Username")).toBeVisible();
    await expect(page.getByRole("link")).toHaveCount(0);
  });
});

test.describe("recovery", () => {
  test("request a link", async ({ page, api }) => {
    await page.goto("/ui/recover");
    await expect(field(page, "Email address")).toBeFocused();
    await button(page, "Send link").click();
    await expect(alert(page)).toHaveText("Enter your email address.");
    await field(page, "Email address").fill("alice");
    await page.keyboard.press("Enter");
    await expect(alert(page)).toHaveText("Enter a full email address.");
    await expect(field(page, "Email address")).toBeFocused();
    expect(api.accountRequests.requests).toEqual([]);

    await field(page, "Email address").fill(" alice@example.com ");
    await page.keyboard.press("Enter");
    await expect(heading(page)).toHaveText("Check your email");
    await expect(page.getByText("If the address belongs to an account")).toBeVisible();
    expect(api.accountRequests.requests).toEqual([
      { action: "_challenge", body: null },
      { action: "_recover", body: { email: "alice@example.com", solution: SOLUTION } },
    ]);
  });

  test("turned off", async ({ page, api }) => {
    api.site = json(SITE);
    await page.goto("/ui/recover");
    await expect(heading(page)).toHaveText("You can't recover an account here");
    // The page did not know.
    api.site = json("invalidstate", 500);
    await page.reload();
    await field(page, "Email address").fill("alice@example.com");
    api.accountRequests.answers.push(json("as0003featuredisabled", 403));
    await button(page, "Send link").click();
    await expect(heading(page)).toHaveText("You can't recover an account here");
  });

  test("failure, then success", async ({ page, api }) => {
    await page.goto("/ui/recover");
    await field(page, "Email address").fill("alice@example.com");
    api.accountRequests.answers.push(unreachable);
    await button(page, "Send link").click();
    await expect(alert(page)).toContainText("Can't reach the server");
    await button(page, "Send link").click();
    await expect(heading(page)).toHaveText("Check your email");
  });

  test("another tab waits for its challenge", async ({ page, api, context }) => {
    api.accountRequests.answers.push(
      json({ nonce_hex: "00".repeat(32), mask_hex: "ffffffff", timestamp_hex: "00".repeat(8) }),
    );
    await page.goto("/ui/recover");
    await field(page, "Email address").fill("alice@example.com");
    await button(page, "Send link").click();
    await expect.poll(() => api.accountRequests.requests).toHaveLength(1);

    const other = await context.newPage();
    await other.goto("/ui/recover");
    await field(other, "Email address").fill("bob@example.com");
    await button(other, "Send link").click();
    await expect(button(other, "Sending…")).toBeDisabled();
    expect(api.accountRequests.requests).toHaveLength(1);
    await page.close();
    await expect(heading(other)).toHaveText("Check your email");
  });

  test("leaving while the challenge is solved", async ({ page, api }) => {
    await page.goto("/ui/recover");
    await field(page, "Email address").fill("alice@example.com");
    api.accountRequests.answers.push(
      json({ nonce_hex: "00".repeat(32), mask_hex: "ffffffff", timestamp_hex: "00".repeat(8) }),
    );
    await button(page, "Send link").click();
    await expect(button(page, "Sending…")).toBeDisabled();
    // The page still answers.
    await link(page, "Back to sign in").click();
    await expect(field(page, "Username")).toBeFocused();
    expect(api.accountRequests.requests).toHaveLength(1);
  });
});

test.describe("signup", () => {
  test("request an account", async ({ page, api }) => {
    await page.goto("/ui/signup");
    await expect(field(page, "Username")).toBeFocused();
    await field(page, "Username").fill("Erin");
    await field(page, "Email address").fill("erin");
    await button(page, "Request account").click();
    await expect(alert(page)).toHaveText([
      "Use lowercase letters, numbers, dots, dashes or underscores, starting with a letter.",
      "Enter a display name.",
      "Enter a full email address.",
    ]);
    await expect(field(page, "Username")).toBeFocused();
    expect(api.accountRequests.requests).toEqual([]);

    await field(page, "Username").fill("erin");
    await field(page, "Display name").fill("Erin");
    await field(page, "Email address").fill("erin@example.com");
    await button(page, "Request account").click();
    await expect(heading(page)).toHaveText("Check your email");
    await expect(page.getByText("If nothing arrives, try another username.")).toBeVisible();
    const details = { username: "erin", display_name: "Erin", email: "erin@example.com" };
    expect(api.accountRequests.requests.at(-1)).toEqual({
      action: "_signup",
      body: { ...details, solution: SOLUTION },
    });
  });

  test("turned off", async ({ page, api }) => {
    api.site = json(SITE);
    await page.goto("/ui/signup");
    await expect(heading(page)).toHaveText("You can't request an account here");
  });

  test("confirm, then set credentials", async ({ page, api }) => {
    await page.goto(LINKS.verify);
    await expect(heading(page)).toHaveText("Create your account?");
    await expect(page.getByRole("definition")).toHaveText(["erin", "Erin"]);
    await expectNoToken(page);
    // Opening the link does not create the account.
    expect(api.accountRequests.requests).toEqual([{ action: "_verify_info", body: INTENT_CODE }]);

    await button(page, "Create account").click();
    await expect(heading(page)).toHaveText("Set your credentials");
    expect(api.accountRequests.requests.at(-1)).toEqual({ action: "_verify", body: INTENT_CODE });
    await button(page, "Remove passkey MacBook").click();
    await button(page, "Save changes").click();
    await expect(heading(page)).toHaveText("Your credentials are saved");
    await link(page, "Sign in").click();
    await expect(field(page, "Username")).toBeVisible();
  });

  test("links that can't be used", async ({ page, api }) => {
    await page.goto("/ui/signup/verify?token=unknown");
    await expect(heading(page)).toHaveText("This link can't be used");
    await link(page, "Request an account").click();
    await expect(heading(page)).toHaveText("Request an account");

    await page.goto("/ui/signup/verify");
    await expect(page.getByText("Open the link from your email again.")).toBeVisible();

    api.accountRequests.answers.push(json("as0002featuredisabled", 403));
    await page.goto(LINKS.verify);
    await expect(heading(page)).toHaveText("You can't request an account here");
  });

  test("a page that the browser has kept", async ({ page }) => {
    await page.goto(LINKS.verify);
    await expect(button(page, "Create account")).toBeVisible();
    const buttons = await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      return document.querySelectorAll("button").length;
    });
    expect(buttons).toBe(0);
    await expect(page.getByText("Open the link from your email again.")).toBeVisible();
    await expect(button(page, "Create account")).toHaveCount(0);
  });

  test("used while the page was open", async ({ page, api }) => {
    await page.goto(LINKS.verify);
    await expect(button(page, "Create account")).toBeVisible();
    api.accountRequests.answers.push(json("nomatchingentries", 404));
    await button(page, "Create account").click();
    await expect(heading(page)).toHaveText("This link can't be used");
  });

  test("the answer to creating the account is lost", async ({ page, api }) => {
    await page.goto(LINKS.verify);
    await expect(button(page, "Create account")).toBeVisible();
    api.accountRequests.answers.push(unreachable, json("nomatchingentries", 404));
    await button(page, "Create account").click();
    await expect(alert(page)).toContainText("Can't reach the server");
    await button(page, "Create account").click();
    await expect(page.getByText("Your account may exist already.")).toBeVisible();
    await link(page, "Recover your account").click();
    await expect(field(page, "Email address")).toBeFocused();
  });
});

test.describe("setting credentials", () => {
  test("with a link", async ({ page, api }) => {
    await page.goto(LINKS.reset);
    await expect(field(page, "Code")).toHaveValue(INTENT_CODE);
    await expectNoToken(page);
    // The user decides to use it.
    expect(api.credentials.requests).toEqual([]);
    await button(page, "Continue").click();
    await expect(heading(page)).toHaveText("Set your credentials");
    await expect(heading(page)).toBeFocused();
    await expect(page.getByText("For Alice (alice@example.com).")).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Other" })).toHaveCount(0);
    expect(api.credentials.requests).toEqual([{ action: "_exchange_intent", body: INTENT_CODE }]);

    await button(page, "Remove passkey MacBook").click();
    await button(page, "Save changes").click();
    await expect(heading(page)).toHaveText("Your credentials are saved");
  });

  test("the link does not stay in the history", async ({ page }) => {
    await page.goto("/ui/login");
    await page.goto(LINKS.reset);
    await link(page, "Back to sign in").click();
    await expect(field(page, "Username")).toBeVisible();
    await page.goBack();
    await expect(heading(page)).toHaveText("Set your credentials");
    await expectNoToken(page);
    // Somebody else can be there now.
    await expect(field(page, "Code")).toHaveValue("");
    await page.reload();
    await expect(field(page, "Code")).toHaveValue("");
  });

  test("a code on a page that the browser has kept", async ({ page }) => {
    await page.goto(LINKS.reset);
    await expect(field(page, "Code")).toHaveValue(INTENT_CODE);
    // The browser can keep the page as it is right after the event.
    const code = await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      return document.querySelector("input")?.value;
    });
    expect(code).toBe("");
  });

  test("an editor on a page that the browser has kept", async ({ page, api }) => {
    await page.goto(LINKS.reset);
    await button(page, "Continue").click();
    await expect(page.getByRole("heading", { name: "Passkeys" })).toBeVisible();
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await expect(field(page, "Code")).toHaveValue("");
    expect(api.credentials.requests.map(({ action }) => action)).toEqual([
      "_exchange_intent",
      "_cancel",
    ]);
  });

  test("no request has the address with the link", async ({ page }) => {
    const referrers: (string | undefined)[] = [];
    page.on("request", (request) => {
      if (!request.isNavigationRequest()) {
        referrers.push(request.headers()["referer"]);
      }
    });
    await page.goto(LINKS.reset);
    await expect(field(page, "Code")).toHaveValue(INTENT_CODE);
    expect(referrers.length).toBeGreaterThan(2);
    expect(referrers.join()).not.toContain("token");
  });

  test("codes that can't be used", async ({ page, api }) => {
    await page.goto("/ui/reset");
    await button(page, "Continue").click();
    await expect(alert(page)).toHaveText("Enter your code.");
    await field(page, "Code").fill("unknown");
    await button(page, "Continue").click();
    await expect(alert(page)).toContainText("This code can't be used.");
    await expect(field(page, "Code")).toBeFocused();
    await expect(field(page, "Code")).toHaveValue("unknown");
    await field(page, "Code").fill(` ${INTENT_CODE} `);
    api.credentials.answers.push(unreachable);
    await button(page, "Continue").click();
    await expect(alert(page)).toContainText("Can't reach the server");
    await button(page, "Continue").click();
    await expect(page.getByRole("heading", { name: "Passkeys" })).toBeVisible();
  });

  test("a refused code does not end the user's session", async ({ page, api }) => {
    let checks = 0;
    api.session = async (route) => {
      checks += 1;
      await json(ALICE)(route);
    };
    await page.goto("/ui/");
    await expectSignedIn(page);
    await page.goto(LINKS.reset);
    const before = checks;
    api.credentials.answers.push(json("sessionexpired", 401));
    await button(page, "Continue").click();
    await expect(alert(page)).toContainText("This code can't be used.");
    expect(checks).toBe(before);
    await page.goto("/ui/");
    await expectSignedIn(page);
  });

  test("discard the changes", async ({ page, api }) => {
    await page.goto(LINKS.reset);
    await button(page, "Continue").click();
    await button(page, "Remove passkey MacBook").click();
    await button(page, "Discard").click();
    await page.getByRole("dialog").getByRole("button", { name: "Discard" }).click();
    await expect(heading(page)).toHaveText("Nothing was changed");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(api.credentials.requests.at(-1)?.action).toBe("_cancel");
    await link(page, "Go to sign in").click();
    await expect(field(page, "Username")).toBeVisible();
  });

  test("the link was opened again", async ({ page, api }) => {
    await page.goto(LINKS.reset);
    await button(page, "Continue").click();
    api.credentials.answers.push(json("cu0005intenttokenconflict", 409));
    await button(page, "Remove passkey MacBook").click();
    await expect(alert(page)).toContainText("This link was opened again or turned off");
    await expect(field(page, "Code")).toHaveValue(INTENT_CODE);
  });
});

test.describe("turning off a link", () => {
  test("only when the user decides", async ({ page, api }) => {
    await page.goto(LINKS.revoke);
    await expect(heading(page)).toHaveText("Turn off this link?");
    await expectNoToken(page);
    expect(api.accountRequests.requests).toEqual([]);
    await button(page, "Turn off link").click();
    await expect(heading(page)).toHaveText("The link is turned off");
    expect(api.accountRequests.requests).toEqual([{ action: "_revoke_intent", body: INTENT_CODE }]);
  });

  test("a link that was used", async ({ page, api }) => {
    await page.goto(LINKS.revoke);
    api.accountRequests.answers.push(json("nomatchingentries", 404));
    await button(page, "Turn off link").click();
    await expect(heading(page)).toHaveText("This link can't be turned off");
    await button(page, "Try again").click();
    await button(page, "Turn off link").click();
    await expect(heading(page)).toHaveText("The link is turned off");
  });

  test("without a link", async ({ page }) => {
    await page.goto("/ui/revoke");
    await expect(heading(page)).toHaveText("There is no link to turn off");
  });
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`accessibility in the ${colorScheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/ui/login");
    await expect(link(page, "Can't sign in?")).toBeVisible();
    await checkAccessibility(page);
    for (const [path, name] of [
      ["/ui/recover", "Send link"],
      ["/ui/signup", "Request account"],
      ["/ui/reset", "Continue"],
    ] as const) {
      await page.goto(path);
      await button(page, name).click();
      await expect(alert(page).first()).toBeVisible();
      await checkAccessibility(page);
    }
    await page.goto(LINKS.verify);
    await expect(button(page, "Create account")).toBeVisible();
    await checkAccessibility(page);
    await page.goto(LINKS.revoke);
    await expect(button(page, "Turn off link")).toBeVisible();
    await checkAccessibility(page);
    await page.goto(LINKS.reset);
    await button(page, "Continue").click();
    await expect(page.getByRole("heading", { name: "Passkeys" })).toBeVisible();
    await checkAccessibility(page);
  });
}
