import type { Page } from "@playwright/test";
import { CLIENT_ORIGIN, LOCK_PORT } from "../../dev/settings.ts";
import type { Status } from "../../src/api/scimOutbound.ts";
import { expect, logins, test } from "./accounts.ts";
import { button, field, signIn } from "./pages.ts";

// Run only with the guarded schema in the disposable daemon. No provider or assignments.
// SCIM_OUTBOUND_REHEARSAL=1 pnpm test:kanidmd provisioning
test.skip(process.env["SCIM_OUTBOUND_REHEARSAL"] !== "1", "Requires the 1.14 rehearsal daemon");
test.use({ trace: "off" });

const api = "/v1/scim_outbound";
const headers = { Origin: CLIENT_ORIGIN };

async function readStatus(page: Page, destination: string): Promise<Status> {
  const response = await page.request.post(`${api}/${destination}/_query`, {
    headers: { ...headers, "Content-Type": "application/json" },
    data: JSON.stringify("status"),
  });
  expect(response.status()).toBe(200);
  return (await response.json()).status;
}

async function signOut(page: Page) {
  await button(page, "Sign out").click();
  await expect(page.getByRole("heading", { name: "You're signed out" })).toBeVisible();
}

test("the domain administrator can enable the writer but an unlocked person cannot", async ({
  page,
}) => {
  const { domainAdministrator, person } = logins();
  await signIn(page, domainAdministrator);
  // The harness holds this loopback port and closes every incoming connection.
  const endpoint = `https://127.0.0.1:${LOCK_PORT}/scim/v2`;
  const created = await page.request.post(api, {
    headers,
    data: { command: { create: { endpoint, policy: "Generic" } } },
  });
  expect(created.status()).toBe(200);
  const { destination }: { destination: string } = (await created.json()).applied;
  const path = `/ui/scim-outbound/${destination}`;
  await page.goto(path);
  const enable = button(page, "Enable provisioning");
  await expect(page.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(enable).toHaveCount(0);
  await field(page, "New provider credential").fill("synthetic-only");
  await button(page, "Set credential").press("Enter");
  await expect(button(page, "Replace credential")).toBeVisible();
  const replica = (await readStatus(page, destination)).local_replica;
  if (!replica) throw new Error("Missing responding replica UUID");
  await expect(page.getByText("Responding replica UUID")).toContainText(replica);
  await field(page, "Writer replica UUID").fill(replica);
  await page.getByLabel(/Issue a new writer generation/).check();
  await button(page, "Designate writer").press("Enter");
  await page.getByLabel(/I verified that any previous writer is isolated/).check();
  await expect(enable).toHaveCount(0);
  await button(page, "Activate local writer").press("Enter");
  await expect(enable).toBeVisible();

  const before = await readStatus(page, destination);
  expect(before).toMatchObject({
    enabled: false,
    configured: true,
    local_activation: "active",
    endpoint,
  });
  expect(before.rules).toEqual({});
  const command = {
    enable: { revision: before.revision, generation: before.designation!.generation },
  };
  await signOut(page);
  await signIn(page, person);
  await page.goto(path);
  await expect(page.getByRole("alert")).toContainText("unavailable or hidden");
  await expect(enable).toHaveCount(0);
  await expect(page.getByText(replica)).toHaveCount(0);
  // The regular user's page has no enable control. Send the same request from this
  // browser session to exercise the server's independent checks before and after unlock.
  const attempt = () =>
    page.evaluate(
      async ({ url, body }) => {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return response.status;
      },
      { url: api, body: { destination, command } },
    );
  expect(await attempt()).toBe(403);
  await button(page, "Unlock editing").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Password").fill(person.password);
  await dialog.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("unavailable or hidden");
  await expect(enable).toHaveCount(0);
  expect(await attempt()).toBe(404);

  await signOut(page);
  await signIn(page, domainAdministrator);
  expect(await readStatus(page, destination)).toEqual(before);
  await page.goto(path);
  const confirm = page.getByLabel(/I approve provisioning with the saved rules/);
  await enable.press("Enter");
  await expect(confirm).toBeFocused();
  await confirm.press("Space");
  const submitted = page.waitForRequest(CLIENT_ORIGIN + api);
  await enable.press("Enter");
  expect((await submitted).postDataJSON()).toEqual({ destination, command });
  await expect(button(page, "Pause provisioning")).toBeVisible();
  const after = await readStatus(page, destination);
  expect(after.enabled).toBe(true);
  expect(after.revision).not.toBe(before.revision);
  expect(after.designation).toEqual(before.designation);
  await expect(page.getByText(/Kanidm saved revision/)).toContainText(after.revision);
  await page.getByLabel(/Pause provisioning for/).check();
  await button(page, "Pause provisioning").press("Enter");
  await expect(button(page, "Resume provisioning")).toBeVisible();
  expect((await readStatus(page, destination)).paused).toBe(true);
});
