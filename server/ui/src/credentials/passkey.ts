import { encodeBase64Url } from "@/api/base64url";
import type { CreationOptions, NewKey } from "@/api/credentials";
import { KeyError, failureOf } from "@/login/webauthn";

/**
 * Create a passkey.
 *
 * Errors other than `KeyError` mean that `signal` was aborted.
 */
export async function createKey(options: CreationOptions, signal: AbortSignal): Promise<NewKey> {
  if (!("PublicKeyCredential" in window)) {
    throw new KeyError("unsupported");
  }
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({ publicKey: options, signal });
  } catch (cause) {
    signal.throwIfAborted();
    throw new KeyError(failureOf(cause), cause);
  }
  signal.throwIfAborted();
  if (
    !(credential instanceof PublicKeyCredential) ||
    !(credential.response instanceof AuthenticatorAttestationResponse)
  ) {
    throw new KeyError("failed");
  }
  const { id, rawId, type, response } = credential;
  return {
    id,
    rawId: encodeBase64Url(rawId),
    type,
    response: {
      attestationObject: encodeBase64Url(response.attestationObject),
      clientDataJSON: encodeBase64Url(response.clientDataJSON),
      transports: response.getTransports(),
    },
    extensions: credential.getClientExtensionResults(),
  };
}
