import * as v from "valibot";
import { request } from "./request";

const Site = v.object({
  display_name: v.string(),
  /** If true, the image is at `SITE_IMAGE`. */
  has_image: v.boolean(),
  signup_enabled: v.boolean(),
  recovery_enabled: v.boolean(),
});

export type Site = v.InferOutput<typeof Site>;

export const SITE_IMAGE = "/v1/site/image";

export function getSite(signal: AbortSignal): Promise<Site> {
  return request("GET", "/v1/site", Site, { signal });
}
