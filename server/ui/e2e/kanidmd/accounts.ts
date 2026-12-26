import type { Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Accounts } from "../../dev/accounts.ts";
import { LOGINS_FILE, type Login, type Logins } from "../../dev/settings.ts";
import { test as base } from "../test.ts";

export { expect, returnToPage } from "../test.ts";

/** The accounts that kanidmd starts with. */
export function logins(): Logins {
  return JSON.parse(readFileSync(LOGINS_FILE, "utf8"));
}

/** A name for an account of one test, as failed attempts lock an account for a moment. */
export const uniqueName = () => `person_${randomBytes(6).toString("hex")}`;

/** Create a person with a passkey, which the authenticator of the page keeps. */
export async function createWithPasskey(accounts: Accounts, page: Page): Promise<Login> {
  const person = await accounts.create(uniqueName(), "Synthetic Person");
  await accounts.update(person, async (send) => {
    const { mfaregstate: state } = await send("passkeyinit");
    if (typeof state !== "object" || !("Passkey" in state)) {
      throw new Error("kanidmd did not return a challenge");
    }
    const passkey = await page.evaluate(async (options) => {
      const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
      const credential = await navigator.credentials.create({ publicKey });
      return credential instanceof PublicKeyCredential ? credential.toJSON() : null;
    }, state.Passkey.publicKey);
    await send({ passkeyfinish: ["passkey", passkey] });
  });
  return person;
}

export const test = base.extend<object, { accounts: Accounts; administrator: Accounts }>({
  accounts: [
    // Playwright requires a pattern here.
    // oxlint-disable-next-line no-empty-pattern
    async ({}, use) => use(await Accounts.signIn(logins().administrator)),
    { scope: "worker" },
  ],
  administrator: [
    // oxlint-disable-next-line no-empty-pattern
    async ({}, use) => use(await Accounts.signIn(logins().domainAdministrator)),
    { scope: "worker" },
  ],
});
