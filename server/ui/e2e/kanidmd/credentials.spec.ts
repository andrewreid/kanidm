import type { Page } from "@playwright/test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { Authenticator } from "../authenticator.ts";
import { expect, logins, test, uniqueName } from "./accounts.ts";
import { button, enterUsername, expectSignedIn, field, heading, signIn, unlock } from "./pages.ts";

const dialog = (page: Page) => page.getByRole("dialog");
const section = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
const newPassword = () => randomBytes(18).toString("base64url");

async function choosePassword(page: Page, password: string) {
  await field(page, "New password").fill(password);
  await field(page, "Repeat new password").fill(password);
  await button(page, "Continue").click();
  await expect(dialog(page)).toHaveCount(0);
}

/** A new public key, in the format of OpenSSH. */
function sshKey(): string {
  const { publicKey } = generateKeyPairSync("ed25519");
  const { x = "" } = publicKey.export({ format: "jwk" });
  const parts = [Buffer.from("ssh-ed25519"), Buffer.from(x, "base64url")].flatMap((part) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length);
    return [length, part];
  });
  return `ssh-ed25519 ${Buffer.concat(parts).toString("base64")}`;
}

test("add a passkey and change the password, then sign in with each", async ({
  page,
  accounts,
}) => {
  await Authenticator.create(page);
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  await signIn(page, person);
  await page.goto("/ui/credentials");
  await page.getByRole("main").getByRole("button", { name: "Unlock editing" }).click();
  await unlock(page, person);
  // Only people with a POSIX account have these.
  await expect(section(page, "Passkeys")).toBeVisible();
  await expect(section(page, "SSH keys")).toHaveCount(0);
  await expect(section(page, "UNIX password")).toHaveCount(0);

  await button(page, "Add passkey").click();
  await field(page, "Name").fill("Synthetic key");
  await button(page, "Create passkey").click();
  await expect(button(page, "Remove passkey Synthetic key")).toBeVisible();

  await button(page, "Change password").click();
  await field(page, "New password").fill("password");
  await field(page, "Repeat new password").fill("password");
  await button(page, "Continue").click();
  await expect(page.getByRole("alert")).toBeVisible();
  const password = newPassword();
  await choosePassword(page, password);
  await button(page, "Save changes").click();
  // kanidmd ends the sessions that began with the old password.
  await expect(heading(page)).toHaveText("Your credentials are saved");

  await page.getByRole("link", { name: "Sign in" }).click();
  await enterUsername(page, person.username);
  await button(page, "Use a passkey").click();
  // This returns to the page that they were on.
  await expect(heading(page)).toHaveText("Credentials");
  await page.context().clearCookies();
  await page.goto("/ui/");
  await enterUsername(page, person.username);
  await button(page, "Use password").click();
  await field(page, "Password").fill(password);
  await button(page, "Sign in").click();
  await expectSignedIn(page, person.username);
});

test("SSH keys and UNIX password", async ({ page, accounts }) => {
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  await accounts.enablePosix(person);
  await signIn(page, person);
  await page.goto("/ui/credentials");
  await page.getByRole("main").getByRole("button", { name: "Unlock editing" }).click();
  await unlock(page, person);

  await button(page, "Add SSH key").click();
  await field(page, "Name").fill("laptop");
  await field(page, "Public key").fill(sshKey());
  await button(page, "Add key").click();
  await expect(button(page, "Remove SSH key laptop")).toBeVisible();
  await button(page, "Set UNIX password").click();
  await choosePassword(page, newPassword());
  await button(page, "Save changes").click();
  await expect(page.getByText("Credentials saved")).toBeVisible();
  await page.reload();
  await expect(button(page, "Remove SSH key laptop")).toBeVisible();
  await expect(button(page, "Remove UNIX password")).toBeVisible();
});

test("changes that are discarded, and the network password", async ({ page, accounts }) => {
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  await signIn(page, person);
  await page.goto("/ui/credentials");
  await page.getByRole("main").getByRole("button", { name: "Unlock editing" }).click();
  await unlock(page, person);
  await button(page, "Change password").click();
  await choosePassword(page, newPassword());
  await page.getByRole("link", { name: "Applications" }).click();
  await dialog(page).getByRole("button", { name: "Discard" }).click();
  await expectSignedIn(page, person.username);

  await page.goto("/ui/credentials");
  await button(page, "Show network password").click();
  await button(page, "Create").click();
  await expect(button(page, "Replace")).toBeVisible();
  await button(page, "Done").click();

  // The password is still the first one.
  await page.context().clearCookies();
  await signIn(page, person);
});

test("set credentials on another device", async ({ page, browser, accounts }) => {
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  await signIn(page, person);
  await page.goto("/ui/credentials");
  await page.getByRole("main").getByRole("button", { name: "Unlock editing" }).click();
  await unlock(page, person);
  await button(page, "Show code").click();
  const link = await dialog(page).getByText("/ui/reset?token=").textContent();

  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const device = await context.newPage();
  await device.goto(link ?? "");
  await expect(device).toHaveURL(/\/ui\/reset$/);
  await button(device, "Continue").click();
  await expect(device.getByText(`${person.username}@localhost`)).toBeVisible();
  await button(device, "Change password").click();
  const password = newPassword();
  await choosePassword(device, password);
  await button(device, "Save changes").click();
  await expect(heading(device)).toHaveText("Your credentials are saved");
  await signIn(device, { ...person, password });
  await context.close();
});

test("request an account", async ({ page, accounts }) => {
  const username = uniqueName();
  const address = `${username}@example.com`;
  await page.goto("/ui/login");
  await page.getByRole("link", { name: "Request an account" }).click();
  await field(page, "Username").fill(username);
  await field(page, "Display name").fill("Synthetic Person");
  await field(page, "Email address").fill(address);
  await button(page, "Request account").click();
  await expect(heading(page)).toHaveText("Check your email", { timeout: 20_000 });

  const [token] = await accounts.linkTokens(address);
  await page.goto(`/ui/signup/verify?token=${token}`);
  await expect(page.getByRole("definition")).toHaveText([username, "Synthetic Person"]);
  await button(page, "Create account").click();
  await expect(heading(page)).toHaveText("Set your credentials");
  const password = newPassword();
  await button(page, "Add password").click();
  await choosePassword(page, password);
  await button(page, "Save changes").click();
  await expect(heading(page)).toHaveText("Your credentials are saved");
  await signIn(page, { username, password });
});

test("recover an account, and turn off a link", async ({ page, accounts }) => {
  const person = await accounts.createWithPassword(uniqueName(), "Synthetic Person");
  const address = `${person.username}@example.com`;
  await accounts.setMail(person, address);
  await page.goto("/ui/login");
  await page.getByRole("link", { name: "Can't sign in?" }).click();
  await field(page, "Email address").fill(address);
  await button(page, "Send link").click();
  await expect(heading(page)).toHaveText("Check your email", { timeout: 20_000 });
  const [token] = await accounts.linkTokens(address);

  await page.goto(`/ui/revoke?token=${token}`);
  await button(page, "Turn off link").click();
  await expect(heading(page)).toHaveText("The link is turned off");
  await page.goto(`/ui/reset?token=${token}`);
  await button(page, "Continue").click();
  await expect(page.getByRole("alert")).toContainText("This code can't be used.");
});

test("a refused code does not end the session", async ({ page }) => {
  const { posixPerson } = logins();
  await signIn(page, posixPerson);
  await page.goto("/ui/reset?token=unknown");
  await button(page, "Continue").click();
  await expect(page.getByRole("alert")).toContainText("This code can't be used.");
  await page.goto("/ui/");
  await expectSignedIn(page, posixPerson.username);
});
