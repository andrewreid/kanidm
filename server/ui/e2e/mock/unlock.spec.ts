import type { Page } from "@playwright/test";
import { Authenticator } from "../authenticator.ts";
import {
  ALICE,
  CODE,
  OPERATION_ID,
  PASSWORD,
  denied,
  expect,
  json,
  returnToPage,
  state,
  test,
  unlockedSession,
  unreachable,
} from "./api.ts";
import { checkAccessibility } from "./accessibility.ts";

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Unlock editing" });
const unlock = (page: Page) => page.getByRole("button", { name: "Unlock editing" });
const code = (page: Page) => dialog(page).getByLabel("Authenticator code");
const password = (page: Page) => dialog(page).getByLabel("Password");
const submit = (page: Page) => dialog(page).getByRole("button", { name: "Unlock", exact: true });
const alert = (page: Page) => dialog(page).getByRole("alert");
const announcement = (page: Page) => page.locator("header [aria-live=polite]");

/** Leave something in the page that is lost if the page is shown again from the start. */
async function markPage(page: Page) {
  await page.goto("/ui/credentials");
  await heading(page).evaluate((element) => {
    const input = document.createElement("input");
    input.id = "unsaved";
    input.value = "Unsaved text";
    element.after(input);
  });
}

async function expectPageUnchanged(page: Page) {
  await expect(page).toHaveURL("/ui/credentials");
  await expect(page.locator("#unsaved")).toHaveValue("Unsaved text");
}

test("code and password, with the keyboard only", async ({ page, api }) => {
  await markPage(page);
  await expect(announcement(page)).toBeEmpty();
  await unlock(page).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveAccessibleDescription(/^Confirm it's you with your code/);
  await expect(code(page)).toBeFocused();
  await page.keyboard.type(CODE);
  await page.keyboard.press("Tab");
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press("Enter");

  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("banner")).toContainText("Editing unlocked");
  await expect(page.getByRole("timer")).toBeVisible();
  await expect(unlock(page)).toHaveCount(0);
  await expect(heading(page)).toBeFocused();
  await expect(announcement(page)).toHaveText("Editing unlocked");
  await expectPageUnchanged(page);
  expect(api.login.requests).toEqual([
    "cookie",
    { step: { cred: { totp: Number(CODE) } } },
    { step: { cred: { password: PASSWORD } } },
  ]);
  expect(api.login.queries[0]).toBe("?return_to=%2Fui%2Fcredentials");
});

test("password only", async ({ page, api }) => {
  api.login.unlockMethod = "password";
  await page.goto("/ui/");
  await unlock(page).click();
  await expect(password(page)).toBeFocused();
  await expect(code(page)).toHaveCount(0);
  await password(page).fill(PASSWORD);
  await submit(page).click();
  await expect(page.getByRole("timer")).toBeVisible();
});

test("passkey", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  api.login.unlockMethod = "passkey";
  await authenticator.setVerified(false);
  await page.goto("/ui/");
  await unlock(page).click();
  const usePasskey = dialog(page).getByRole("button", { name: "Use passkey" });
  await expect(usePasskey).toBeFocused();
  // The browser only asks once the user is ready.
  expect(api.login.requests).toEqual(["cookie"]);
  await page.keyboard.press("Enter");
  await expect(alert(page)).toContainText("Editing is still locked");
  await expect(alert(page)).toContainText("The request was cancelled");
  await authenticator.setVerified(true);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("timer")).toBeVisible();
});

test("security key and password", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  api.login.unlockMethod = "passwordsecuritykey";
  await page.goto("/ui/");
  await unlock(page).click();
  await dialog(page).getByRole("button", { name: "Use security key" }).click();
  await expect(password(page)).toBeFocused();
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("timer")).toBeVisible();
});

test("external provider", async ({ page, api, problems }) => {
  const location = "https://provider.example/authorise";
  await page.route(location, (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Provider</h1>" }),
  );
  await page.goto("/ui/credentials");
  api.login.answers.push(state({ external: { location } }));
  await unlock(page).click();
  await expect(page).toHaveURL(location);
  expect(problems).toEqual(["Request to another origin: https://provider.example"]);
  problems.length = 0;
});

test("cancelled", async ({ page, api }) => {
  await markPage(page);
  for (const cancel of [
    () => page.keyboard.press("Escape"),
    () => dialog(page).getByRole("button", { name: "Not now" }).click(),
  ]) {
    await unlock(page).click();
    await code(page).fill(CODE);
    await cancel();
    await expect(dialog(page)).toHaveCount(0);
    await expect(unlock(page)).toBeFocused();
  }
  // Pressing outside of it does not discard what was entered.
  await unlock(page).click();
  await expect(code(page)).toHaveValue("");
  await code(page).fill(CODE);
  await page.mouse.click(5, 5);
  await expect(code(page)).toHaveValue(CODE);

  await expectPageUnchanged(page);
  await expect(announcement(page)).toBeEmpty();
  expect(api.login.requests).toEqual(["cookie", "cookie", "cookie"]);
});

test("cancelled while waiting for a passkey", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  api.login.unlockMethod = "passkey";
  await authenticator.setPresent(false);
  await page.goto("/ui/");
  await unlock(page).click();
  const usePasskey = dialog(page).getByRole("button", { name: "Use passkey" });
  await usePasskey.click();
  await expect(usePasskey).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  await authenticator.setPresent(true);
  await unlock(page).click();
  await usePasskey.click();
  await expect(page.getByRole("timer")).toBeVisible();
  expect(api.login.requests).toEqual([
    "cookie",
    "cookie",
    { step: { cred: { passkey: expect.anything() } } },
  ]);
});

test("cancelled after the password was sent", async ({ page, api }) => {
  api.login.unlockMethod = "password";
  await markPage(page);
  await unlock(page).click();
  await expect(password(page)).toBeFocused();
  const { promise, resolve } = Promise.withResolvers<void>();
  api.login.answers.push(async (route) => {
    await promise;
    api.session = json(unlockedSession());
    await state({ success: "" })(route);
  });
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(submit(page)).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  resolve();
  // This shows what the server did.
  await expect(page.getByRole("timer")).toBeVisible();
  await expect(announcement(page)).toHaveText("Editing unlocked");
  await expectPageUnchanged(page);
});

test("wrong password, then right", async ({ page, api }) => {
  await markPage(page);
  await unlock(page).click();
  await code(page).fill(CODE);
  await password(page).fill("wrong");
  await page.keyboard.press("Enter");
  await expect(password(page)).toHaveAccessibleDescription("Incorrect password. Try again.");
  await expect(alert(page)).toHaveText("Incorrect password. Try again.");
  await expect(code(page)).toBeFocused();
  await expect(code(page)).toHaveValue("");
  await expect(password(page)).toHaveValue("");
  await expectPageUnchanged(page);
  expect(api.login.requests).toHaveLength(3);

  await code(page).fill(CODE);
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("timer")).toBeVisible();
  await expectPageUnchanged(page);
});

test("failures to begin", async ({ page, api }) => {
  await markPage(page);
  api.login.answers.push(
    denied("invalid credential message"),
    denied("Credential is temporarily locked"),
    json("invalidstate", 500),
    unreachable,
  );
  await unlock(page).click();
  const retry = dialog(page).getByRole("button", { name: "Try again" });
  await expect(alert(page)).toContainText("can't be used to unlock editing");
  await expect(retry).toBeFocused();
  await retry.click();
  await expect(alert(page)).toContainText("too many failed attempts");
  await retry.click();
  await expect(alert(page)).toContainText(OPERATION_ID);
  await retry.click();
  await expect(alert(page)).toContainText("Can't reach the server");
  await retry.click();
  await expect(code(page)).toBeFocused();
  await expectPageUnchanged(page);
});

test("success that does not unlock editing", async ({ page, api }) => {
  api.login.unlockMethod = "password";
  await page.goto("/ui/");
  await unlock(page).click();
  await expect(password(page)).toBeFocused();
  api.login.answers.push(state({ success: "" }));
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(alert(page)).toContainText("didn't unlock editing");
  await expect(page.getByRole("timer")).toHaveCount(0);
});

test("session that has ended", async ({ page, api }) => {
  await page.goto("/ui/credentials");
  await expect(heading(page)).toHaveText("Credentials");
  api.session = json({ state: "expired" });
  api.login.answers.push(json("sessionexpired", 401));
  await unlock(page).click();
  await expect(heading(page)).toHaveText("Your session has ended");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(heading(page)).toBeFocused();
});

test("another account that signs in while the dialog is open", async ({ page, api }) => {
  await page.goto("/ui/");
  await unlock(page).click();
  await code(page).fill(CODE);
  api.session = json({
    ...ALICE,
    uuid: "11111111-2222-4333-8444-666666666666",
    display_name: "Bob",
  });
  await page.evaluate(returnToPage);
  await expect(heading(page)).toHaveText("Welcome, Bob");
  await expect(dialog(page)).toHaveCount(0);
});

test("unlocked in another tab while the dialog is open", async ({ page, api }) => {
  await page.goto("/ui/");
  await unlock(page).click();
  await expect(code(page)).toBeFocused();
  api.session = json(unlockedSession());
  await page.evaluate(returnToPage);
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("timer")).toBeVisible();

  // It does not open again by itself.
  api.session = json(ALICE);
  await page.evaluate(returnToPage);
  await expect(unlock(page)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(announcement(page)).toHaveText("Editing has locked again");
});

test("read-only session", async ({ page, api }) => {
  api.session = json({ ...ALICE, privilege: { state: "read_only" } });
  await page.goto("/ui/");
  await expect(page.getByRole("banner")).toContainText("Read-only session");
  await expect(unlock(page)).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`accessibility in the ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test("code and password", async ({ page }) => {
      await page.goto("/ui/");
      await unlock(page).click();
      await expect(code(page)).toBeFocused();
      await checkAccessibility(page);
      await submit(page).click();
      await expect(alert(page)).toHaveCount(2);
      await checkAccessibility(page);
    });

    test("passkey", async ({ page, api }) => {
      api.login.unlockMethod = "passkey";
      await page.goto("/ui/");
      await unlock(page).click();
      await expect(dialog(page).getByRole("button", { name: "Use passkey" })).toBeFocused();
      await checkAccessibility(page);
    });

    test("failure to begin", async ({ page, api }) => {
      api.login.answers.push(json("invalidstate", 500));
      await page.goto("/ui/");
      await unlock(page).click();
      await expect(alert(page)).toBeVisible();
      await checkAccessibility(page);
    });
  });
}
