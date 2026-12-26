import { expect, json, test, unreachable } from "./api.ts";
import { checkAccessibility } from "./accessibility.ts";

test("applications", async ({ page }) => {
  await page.goto("/ui/");
  const links = page.getByRole("main").getByRole("link");
  await expect(links).toHaveText([/^Forgejo/, /^HHome Assistant/, /^WWiki/]);
  const forgejo = page.getByRole("link", { name: "Forgejo (opens in a new tab)" });
  await expect(forgejo).toHaveAttribute("href", "https://forgejo.example/");
  await expect(forgejo).toHaveAttribute("target", "_blank");
  await expect(forgejo).toHaveAttribute("rel", "noreferrer");
  const image = forgejo.locator("img");
  await expect(image).toHaveAttribute("src", /\/v1\/oauth2\/[^/]+\/_image$/);
  // This is 0 if the image could not be loaded.
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
});

test("search", async ({ page }) => {
  await page.goto("/ui/");
  const search = page.getByRole("searchbox", { name: "Search applications" });
  const links = page.getByRole("main").getByRole("link");
  await search.fill(" HOME ");
  await expect(links).toHaveCount(1);
  await search.fill("<b>x</b>");
  await expect(links).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("status")).toHaveText(
    'No applications match "<b>x</b>".',
  );
  await search.fill("");
  await expect(links).toHaveCount(3);
});

test("no applications", async ({ page, api }) => {
  api.applications = json([]);
  await page.goto("/ui/");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("No applications yet");
  await expect(page.getByRole("searchbox")).toHaveCount(0);
});

test("failure, then success", async ({ page, api }) => {
  api.applications = json("invalidstate", 500);
  await page.goto("/ui/");
  await expect(page.getByRole("alert")).toBeVisible();
  api.applications = json([]);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No applications yet")).toBeVisible();
});

test("an image that can't be loaded", async ({ page, api }) => {
  api.image = unreachable;
  await page.goto("/ui/");
  await expect(page.getByRole("link", { name: /Forgejo/ })).toHaveText(/^FForgejo/);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`accessibility in the ${colorScheme} theme`, async ({ page, api }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/ui/");
    await expect(page.getByRole("link", { name: /Forgejo/ })).toBeVisible();
    await checkAccessibility(page);
    await page.getByRole("searchbox").fill("x".repeat(80));
    await checkAccessibility(page);
    api.applications = json([]);
    await page.reload();
    await expect(page.getByText("No applications yet")).toBeVisible();
    await checkAccessibility(page);
  });
}
