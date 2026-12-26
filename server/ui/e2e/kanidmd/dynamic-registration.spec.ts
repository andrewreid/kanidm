import { expect, test, uniqueName } from "./accounts.ts";
import { heading, signIn, unlock } from "./pages.ts";

// DCR_REHEARSAL=1 pnpm test:kanidmd dynamic-registration

test.skip(process.env["DCR_REHEARSAL"] !== "1", "Requires the draft registration schema");
test.use({ trace: "off" });

test("an OAuth2 administrator unlocks editing to enable and disable a registration policy", async ({
  accounts,
  page,
}) => {
  const editor = await accounts.createWithPassword(uniqueName(), "Synthetic OAuth2 Administrator");
  await accounts.addToGroup(editor, "idm_oauth2_admins");
  const app = {
    name: uniqueName(),
    displayName: "Synthetic Registration Service",
    address: "https://service.example/callback",
  };
  await accounts.addApplication(app, editor, ["read"], "public");
  await signIn(page, editor);
  await page.getByRole("link", { name: "OAuth2 clients", exact: true }).click();
  await page.getByRole("link", { name: app.displayName, exact: true }).click();
  await expect(heading(page)).toHaveText(app.displayName);
  const tab = page.getByRole("tab", { name: "Dynamic registration" });
  await tab.click();
  const panel = page.getByRole("tabpanel", { name: "Dynamic registration" });
  const enable = "Enable dynamic registration";
  const disabled = "Dynamic registration is disabled.";
  await expect(panel.getByText(disabled, { exact: true })).toBeVisible();

  // The server requires reauthentication for writes and preserves the policy on denial.
  const result = await page.evaluate(async (path) => {
    function post(address: string, body: unknown) {
      return fetch(address, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    }
    const change = await post(path, {
      enable: { allowed_profiles: ["interactive"], scopes: ["read"], eligible: [] },
    });
    const readback = await post(`${path}/_query`, "status");
    const { status } = await readback.json();
    return { change: change.status, readback: readback.status, disabled: status?.policy === null };
  }, `/v1/oauth2/${app.name}/_registration`);
  expect(result).toEqual({ change: 403, readback: 200, disabled: true });

  await expect(panel.getByRole("button", { name: enable })).toHaveCount(0);
  await page.getByRole("banner").getByRole("button", { name: "Unlock editing" }).press("Enter");
  await unlock(page, editor);
  await panel.getByRole("button", { name: enable }).press("Enter");
  const dialog = page.getByRole("dialog", { name: enable });
  await dialog.getByLabel("Allowed scopes", { exact: true }).fill("read");
  const interactive = dialog.getByRole("checkbox", { name: "Interactive" });
  const submit = dialog.getByRole("button", { name: enable });
  await submit.press("Enter");
  await expect(dialog.getByText("Choose at least one profile.")).toBeVisible();
  await expect(interactive).toBeFocused();
  await interactive.check();
  await submit.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByText("Interactive", { exact: true })).toBeVisible();
  await expect(panel.getByText("read", { exact: true })).toBeVisible();
  await expect(panel).toContainText(
    "Nobody is eligible to authorise dynamically registered clients.",
  );
  await expect(panel).toContainText("No active or pending grants match these filters.");

  await page.reload();
  await tab.click();
  await expect(panel.getByText("Interactive", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: /^Disable generation [\da-f-]{36}$/ }).press("Enter");
  const confirmation = page.getByRole("dialog", { name: "Disable generation" });
  await confirmation.getByRole("button", { name: "Disable generation" }).press("Enter");
  await expect(confirmation).toHaveCount(0);
  await expect(panel.getByText(disabled, { exact: true })).toBeVisible();
  await page.reload();
  await tab.click();
  await expect(panel.getByText(disabled, { exact: true })).toBeVisible();
});
