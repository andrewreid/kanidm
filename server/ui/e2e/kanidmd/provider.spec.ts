import type { Page } from "@playwright/test";
import { expect, test } from "./provider.ts";
import { button, enterUsername, heading } from "./pages.ts";

const follow = (page: Page, name: string) => page.getByRole("link", { name }).click();

/** Begin to sign in, as far as the page of the provider. */
async function goToProvider(page: Page, address: string, username: string) {
  await page.goto(address);
  await enterUsername(page, username);
  await expect(heading(page)).toHaveText("Synthetic provider");
}

test("signing in returns to the page that needed it", async ({ page, provider }) => {
  await goToProvider(page, "/ui/credentials?from=a%2Bb", provider.person.username);
  await follow(page, "Allow");
  await expect(heading(page)).toHaveText("Credentials");
  await expect(page).toHaveURL("/ui/credentials?from=a%2Bb");
  // Nothing that a provider confirms can unlock editing.
  await expect(page.getByRole("banner")).toContainText("Read-only session");
  await expect(button(page, "Unlock editing")).toHaveCount(0);
});

test("the provider refuses", async ({ page, provider }) => {
  await goToProvider(page, "/ui/credentials", provider.person.username);
  await follow(page, "Deny");
  await expect(heading(page)).toHaveText("Signing in didn't finish");
  await expect(page).toHaveURL(/\/ui\/login\/external-failed\?opid=[\da-f-]{36}$/);
  await expect(page.getByRole("main")).toContainText(
    new URL(page.url()).searchParams.get("opid") ?? "",
  );
  expect(provider.exchanges).toBe(0);

  await follow(page, "Try again");
  await enterUsername(page, provider.person.username);
  await follow(page, "Allow");
  await expect(heading(page)).toHaveText("Welcome, Synthetic Person");
});

test("the provider returns the browser twice", async ({ page, provider }) => {
  await goToProvider(page, "/ui/", provider.person.username);
  const callback = await page.getByRole("link", { name: "Allow" }).getAttribute("href");
  const exchange = Promise.withResolvers<void>();
  provider.exchange = exchange.promise;
  // This would wait for the exchange.
  await page.getByRole("link", { name: "Allow" }).click({ noWaitAfter: true });
  await expect.poll(() => provider.exchanges).toBe(1);

  const second = await page.context().newPage();
  // Chromium makes a second request for exactly the same address wait for the first.
  await second.goto(`${callback}&again=1`);
  await expect(heading(second)).toHaveText("Signing in didn't finish");
  expect(provider.exchanges).toBe(1);

  exchange.resolve();
  await expect(heading(page)).toHaveText("Welcome, Synthetic Person");
});
