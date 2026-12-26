import type { Page } from "@playwright/test";
import type { Login } from "../../dev/settings.ts";
import { expect } from "../test.ts";

export const heading = (page: Page) => page.getByRole("heading", { level: 1 });
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

export async function enterUsername(page: Page, username: string) {
  await field(page, "Username").fill(username);
  await button(page, "Continue").click();
}

/** Sign in on the login page to an account that only has a password. */
export async function signIn(page: Page, { username, password }: Login) {
  await page.goto("/ui/");
  await enterUsername(page, username);
  await field(page, "Password").fill(password);
  await button(page, "Sign in").click();
  await expect(heading(page)).toHaveText(/^Welcome, /);
}
