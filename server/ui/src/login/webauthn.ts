import type { KeyAssertion, KeyRequest } from "@/api/auth";
import { encodeBase64Url } from "@/api/base64url";

/**
 * Browsers do not say whether the user cancelled, took too long, or had no suitable passkey or
 * security key. These are all "unused".
 */
export type KeyFailure = "unused" | "unsupported" | "failed";

export class KeyError extends Error {
  override name = "KeyError";
  readonly failure: KeyFailure;

  constructor(failure: KeyFailure, cause?: unknown) {
    super("The browser did not return a passkey or security key", { cause });
    this.failure = failure;
  }
}

/**
 * Ask for a passkey or security key.
 *
 * Errors other than `KeyError` mean that `signal` was aborted.
 */
export async function requestKey(request: KeyRequest, signal: AbortSignal): Promise<KeyAssertion> {
  if (!("PublicKeyCredential" in window)) {
    throw new KeyError("unsupported");
  }
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({ publicKey: request, signal });
  } catch (cause) {
    signal.throwIfAborted();
    throw new KeyError(failureOf(cause), cause);
  }
  signal.throwIfAborted();
  if (
    !(credential instanceof PublicKeyCredential) ||
    !(credential.response instanceof AuthenticatorAssertionResponse)
  ) {
    throw new KeyError("failed");
  }
  return toJson(credential, credential.response);
}

export function failureOf(error: unknown): KeyFailure {
  switch (error instanceof Error ? error.name : null) {
    case "NotAllowedError":
      return "unused";
    case "NotSupportedError":
      return "unsupported";
    default:
      return "failed";
  }
}

/** The same as `PublicKeyCredential.toJSON`, which Safari has only had since 18.4. */
export function toJson(
  { id, rawId, type }: Pick<PublicKeyCredential, "id" | "rawId" | "type">,
  response: Pick<
    AuthenticatorAssertionResponse,
    "authenticatorData" | "clientDataJSON" | "signature" | "userHandle"
  >,
): KeyAssertion {
  return {
    id,
    rawId: encodeBase64Url(rawId),
    type,
    response: {
      authenticatorData: encodeBase64Url(response.authenticatorData),
      clientDataJSON: encodeBase64Url(response.clientDataJSON),
      signature: encodeBase64Url(response.signature),
      userHandle: response.userHandle && encodeBase64Url(response.userHandle),
    },
  };
}
