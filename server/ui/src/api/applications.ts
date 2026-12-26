import * as v from "valibot";
import { AppLocation } from "./authorise";
import { request } from "./request";

const OAuth2Application = v.object({
  name: v.string(),
  display_name: v.string(),
  /** Where the user begins to use it. Null if that isn't safe to open. */
  redirect_url: v.fallback(v.nullable(AppLocation), null),
  has_image: v.boolean(),
});

const AppLinks = v.array(
  v.union([
    v.pipe(
      v.object({ Oauth2: OAuth2Application }),
      v.transform(({ Oauth2: { name, display_name, redirect_url, has_image } }) =>
        redirect_url
          ? {
              name,
              displayName: display_name,
              address: redirect_url.address,
              image: has_image ? `/v1/oauth2/${encodeURIComponent(name)}/_image` : null,
            }
          : null,
      ),
    ),
    // A newer server can send other kinds.
    v.pipe(
      v.looseObject({ Oauth2: v.optional(v.never()) }),
      v.transform(() => null),
    ),
  ]),
);

export type Application = NonNullable<v.InferOutput<typeof AppLinks>[number]>;

/** The applications that the user can open, by name. */
export async function getApplications(signal: AbortSignal): Promise<Application[]> {
  const links = await request("GET", "/v1/self/_applinks", AppLinks, { signal });
  return links
    .filter((link) => link !== null)
    .toSorted((a, b) => a.displayName.localeCompare(b.displayName));
}
