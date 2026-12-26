import { useLinkToken } from "@/account/useLinkToken";
import { SetCredentials } from "@/credentials/SetCredentials";

/** Set credentials with a code from an administrator or an email, with or without a session. */
export function ResetPage() {
  return <SetCredentials initialCode={useLinkToken("/ui/reset") ?? ""} />;
}
