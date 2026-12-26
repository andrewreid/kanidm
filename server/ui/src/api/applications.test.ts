import { afterEach, expect, it, vi } from "vitest";
import { getApplications } from "./applications";

const link = (name: string, display_name: string, redirect_url: string, has_image = false) => ({
  Oauth2: { name, display_name, redirect_url, has_image },
});

afterEach(() => vi.unstubAllGlobals());

it("only has applications that are safe to open, by name", async () => {
  const links = [
    link("wiki", "Wiki", "https://wiki.example/"),
    link("evil", "Evil", "javascript:alert(1)"),
    link("a/b", "Forgejo", "https://git.example/", true),
    { Future: { name: "future" } },
  ];
  vi.stubGlobal("fetch", async () => Response.json(links));
  expect(await getApplications(new AbortController().signal)).toEqual([
    {
      name: "a/b",
      displayName: "Forgejo",
      address: "https://git.example/",
      image: "/v1/oauth2/a%2Fb/_image",
    },
    { name: "wiki", displayName: "Wiki", address: "https://wiki.example/", image: null },
  ]);
});
