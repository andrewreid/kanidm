import type { Totp } from "@/api/credentials";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648, without padding as authenticator apps expect. */
export function encodeBase32(bytes: number[]): string {
  let text = "";
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET.charAt((value >> bits) & 31);
    }
    // Only these are still needed.
    value &= (1 << bits) - 1;
  }
  return bits > 0 ? text + ALPHABET.charAt((value << (5 - bits)) & 31) : text;
}

/** The address that authenticator apps read from a QR code. */
export function otpauthAddress({ accountname, issuer, secret, algo, step, digits }: Totp): string {
  const encodedIssuer = encodeURIComponent(issuer);
  const parameters = [
    `secret=${encodeBase32(secret)}`,
    // Apps show a "+" as it is, so this can't be `URLSearchParams`.
    `issuer=${encodedIssuer}`,
    `algorithm=${algo.toUpperCase()}`,
    `digits=${digits}`,
    `period=${step}`,
  ];
  return `otpauth://totp/${encodedIssuer}:${encodeURIComponent(accountname)}?${parameters.join("&")}`;
}
