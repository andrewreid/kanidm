import { describe, expect, it } from "vitest";
import type { Status } from "@/api/credentials";
import { NOTHING_REPLACED, addReplaced, summarise } from "./changes";

const policy = "Modifiable" as const;
const status: Status = {
  spn: "alice@example.com",
  displayName: "Alice",
  portal: null,
  registration: { kind: "none" },
  canCommit: true,
  isDirty: false,
  warnings: [],
  primary: { totp: ["Phone"], securityKeys: [], backupCodes: 8 },
  passkeys: [{ uuid: "1", tag: "Laptop" }],
  attestedPasskeys: [],
  allowedDevices: [],
  hasUnixPassword: true,
  sshKeys: { laptop: "ssh-ed25519 A" },
  policy: {
    primary: policy,
    passkeys: policy,
    attestedPasskeys: policy,
    unixPassword: policy,
    sshKeys: policy,
  },
};

describe("summarise", () => {
  it("is empty without changes", () => {
    expect(summarise(status, status, NOTHING_REPLACED)).toEqual([]);
  });

  it("counts what was added and removed", () => {
    const after: Status = {
      ...status,
      primary: null,
      passkeys: [
        { uuid: "2", tag: "Laptop" },
        { uuid: "3", tag: "Phone" },
      ],
      hasUnixPassword: false,
      sshKeys: {},
    };
    expect(summarise(status, after, NOTHING_REPLACED)).toEqual([
      { kind: "passkeysAdded", count: 2 },
      { kind: "passkeysRemoved", count: 1 },
      { kind: "passwordRemoved", count: 1 },
      { kind: "totpRemoved", count: 1 },
      { kind: "backupCodesRemoved", count: 1 },
      { kind: "sshKeysRemoved", count: 1 },
      { kind: "unixPasswordRemoved", count: 1 },
    ]);
  });

  it("knows what was replaced", () => {
    let replaced = addReplaced(NOTHING_REPLACED, { password: "a" });
    replaced = addReplaced(replaced, "backupcodegenerate");
    replaced = addReplaced(replaced, { unixpassword: "a" });
    const kinds = (after: Status) => summarise(status, after, replaced).map(({ kind }) => kind);
    expect(kinds(status)).toEqual(["passwordChanged", "backupCodesCreated", "unixPasswordChanged"]);
    // They were removed again.
    expect(kinds({ ...status, primary: null, hasUnixPassword: false })).toEqual([
      "passwordRemoved",
      "totpRemoved",
      "backupCodesRemoved",
      "unixPasswordRemoved",
    ]);
  });
});
