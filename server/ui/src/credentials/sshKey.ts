/** The types that the server accepts, with the names that `ssh-keygen -l` shows. */
const TYPES = new Map([
  ["ssh-ed25519", "ED25519"],
  ["sk-ssh-ed25519@openssh.com", "ED25519-SK"],
  ["ssh-mldsa44-ed25519", "MLDSA44-ED25519"],
  ["ecdsa-sha2-nistp256", "ECDSA"],
  ["ecdsa-sha2-nistp384", "ECDSA"],
  ["ecdsa-sha2-nistp521", "ECDSA"],
  ["sk-ecdsa-sha2-nistp256@openssh.com", "ECDSA-SK"],
  ["ssh-rsa", "RSA"],
  ["ssh-dss", "DSA"],
]);

export interface SshKey {
  /** The key as the server expects it, on one line. */
  text: string;
  type: string;
  data: Uint8Array<ArrayBuffer>;
}

/** Read an OpenSSH public key. This is null if it is anything else, such as a private key. */
export function parseSshKey(input: string): SshKey | null {
  const text = input.trim();
  const [name = "", encoded = ""] = text.split(/[ \t]+/);
  const type = TYPES.get(name);
  if (!type || /[\r\n]/.test(text)) {
    return null;
  }
  try {
    const data = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    // The data begins with the length of the type, and then has the type again.
    const end = 4 + new DataView(data.buffer).getUint32(0);
    const embedded = new TextDecoder().decode(data.subarray(4, end));
    return embedded === name && data.length > end ? { text, type, data } : null;
  } catch {
    return null;
  }
}

/** The fingerprint as `ssh-keygen -l` shows it. */
export async function fingerprint(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return `SHA256:${btoa(String.fromCharCode(...hash)).replaceAll("=", "")}`;
}

/** What the server accepts as the name of a key. */
export const SSH_KEY_NAME = /^[a-zA-Z0-9][ a-zA-Z0-9\-_.@]{0,63}$/;
