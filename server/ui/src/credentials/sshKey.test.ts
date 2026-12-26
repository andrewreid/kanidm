import { expect, it } from "vitest";
import { SSH_KEY_NAME, fingerprint, parseSshKey } from "./sshKey";

/** Synthetic: the public key is 32 bytes of the same value. */
function key(type: string, embedded = type): string {
  const part = (value: string) => String.fromCharCode(0, 0, 0, value.length) + value;
  return `${type} ${btoa(part(embedded) + part("\u0007".repeat(32)))}`;
}

it.each([
  ["ssh-ed25519", "ED25519"],
  ["ssh-rsa", "RSA"],
  ["ecdsa-sha2-nistp384", "ECDSA"],
  ["sk-ssh-ed25519@openssh.com", "ED25519-SK"],
])("reads a key of type %s", (name, type) => {
  const text = `${key(name)} lena@laptop`;
  expect(parseSshKey(`\n ${text} \n`)).toMatchObject({ text, type });
});

it.each([
  "",
  "ssh-ed25519",
  "ssh-ed25519 !",
  "ssh-ed25519 AAAA",
  key("constructor"),
  key("ssh-ed25519", "ssh-rsa"),
  `${key("ssh-ed25519")}\n${key("ssh-ed25519")}`,
  `command="true" ${key("ssh-ed25519")}`,
  "-----BEGIN OPENSSH PRIVATE KEY-----",
])("rejects %j", (text) => {
  expect(parseSshKey(text)).toBeNull();
});

it("shows the fingerprint as ssh-keygen does", async () => {
  // The result of `ssh-keygen -lf`.
  const parsed = parseSshKey(key("ssh-ed25519"));
  expect(parsed && (await fingerprint(parsed.data))).toBe(
    "SHA256:gNSIRW+2Iyiuvsdp/bgjy38bvWHw6wQm3tuoXrl3WjQ",
  );
});

it.each([
  ["laptop", true],
  ["Work laptop (old)", false],
  ["lena@laptop-2.home", true],
  [" laptop", false],
  ["é", false],
  ["a".repeat(64), true],
  ["a".repeat(65), false],
])("the name %j is accepted: %s", (name, isAccepted) => {
  expect(SSH_KEY_NAME.test(name)).toBe(isAccepted);
});
