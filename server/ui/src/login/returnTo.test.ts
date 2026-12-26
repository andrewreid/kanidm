import { beforeEach, expect, it, vi } from "vitest";
import { safeReturnTo } from "./returnTo";

beforeEach(() => {
  vi.stubGlobal("window", { location: { origin: "https://idm.example.com" } });
});

it.each([
  "/ui",
  "/ui/",
  "/ui/credentials",
  "/ui/people/alice?tab=groups",
  "/ui/logins",
  "/ui/people?name=%C3%A9%20100%25",
])("allows %s", (path) => {
  expect(safeReturnTo(path)).toBe(path);
});

it.each([
  undefined,
  null,
  1,
  ["/ui/credentials"],
  "",
  "ui/credentials",
  "https://evil.example/ui",
  "https://idm.example.com/ui/credentials",
  "//evil.example/ui",
  "///evil.example/ui",
  "/\\evil.example/ui",
  "\\\\evil.example/ui",
  "/ui\\..\\v1",
  "/\t/evil.example/ui",
  "/ui/\nx",
  "/ui/\u0000",
  "javascript:alert(1)",
  "/",
  "/uix",
  "/v1/logout",
  "/ui/../v1/logout",
  "/ui/%2e%2e/v1/logout",
  "/ui/login",
  "/ui/login/external-failed",
  "/ui/x/../login?return_to=/ui",
  // The router reads these as pages of the login too.
  "/ui/LOGIN/external-failed",
  "/ui//login/external-failed",
  "/ui/%6Cogin/external-failed",
  "/ui/%zz",
  "/ui/%FF",
  // The server refuses these.
  "/ui/%2F%2Fevil.example",
  "/ui/a%252eb",
  "/ui/a?b=%0D%0Ac",
  "/ui/a?b=%5C",
  "/ui/a%7F",
  `/ui/${"a".repeat(2048)}`,
])("replaces %j with the home page", (value) => {
  expect(safeReturnTo(value)).toBe("/ui");
});

it("leaves out the fragment", () => {
  expect(safeReturnTo("/ui/credentials#x")).toBe("/ui/credentials");
});
