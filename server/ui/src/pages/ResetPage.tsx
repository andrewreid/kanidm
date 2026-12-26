import { useState } from "react";
import { linkToken } from "@/account/linkToken";
import { SetCredentials } from "@/credentials/SetCredentials";

/** Set credentials with a code from an administrator or an email, with or without a session. */
export function ResetPage() {
  const [code] = useState(() => linkToken("/ui/reset") ?? "");
  return <SetCredentials initialCode={code} />;
}
