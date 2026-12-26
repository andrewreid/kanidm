import type { Change, Status } from "@/api/credentials";

/** What the server can't show in a status: that the user replaced something. */
export interface Replaced {
  password: boolean;
  backupCodes: boolean;
  unixPassword: boolean;
}

export const NOTHING_REPLACED: Replaced = {
  password: false,
  backupCodes: false,
  unixPassword: false,
};

/** Keep what was replaced up to date after the server has prepared a change. */
export function addReplaced(replaced: Replaced, change: Change): Replaced {
  if (change === "backupcodegenerate") {
    return { ...replaced, backupCodes: true };
  }
  if (typeof change === "object") {
    if ("password" in change) {
      return { ...replaced, password: true };
    }
    if ("unixpassword" in change) {
      return { ...replaced, unixPassword: true };
    }
  }
  return replaced;
}

export type Summary = {
  kind:
    | "passkeysAdded"
    | "passkeysRemoved"
    | "passwordAdded"
    | "passwordChanged"
    | "passwordRemoved"
    | "totpAdded"
    | "totpRemoved"
    | "backupCodesCreated"
    | "backupCodesRemoved"
    | "sshKeysAdded"
    | "sshKeysRemoved"
    | "unixPasswordChanged"
    | "unixPasswordRemoved";
  count: number;
}[];

const missingFrom = (list: string[], values: string[]) =>
  values.filter((value) => !list.includes(value)).length;

/** What saving changes, compared with the credentials at the start. */
export function summarise(before: Status, after: Status, replaced: Replaced): Summary {
  const passkeys = ({ passkeys: any, attestedPasskeys }: Status) =>
    [...any, ...attestedPasskeys].map(({ uuid }) => uuid);
  const totp = ({ primary }: Status) => primary?.totp ?? [];
  const sshKeys = ({ sshKeys: keys }: Status) =>
    Object.entries(keys).map(([name, key]) => `${name} ${key}`);
  const isKept = before.primary !== null && after.primary !== null;
  const hasBackupCodes = Boolean(after.primary?.backupCodes);

  const all: [Summary[number]["kind"], number | boolean][] = [
    ["passkeysAdded", missingFrom(passkeys(before), passkeys(after))],
    ["passkeysRemoved", missingFrom(passkeys(after), passkeys(before))],
    ["passwordAdded", !before.primary && after.primary !== null],
    ["passwordChanged", isKept && replaced.password],
    ["passwordRemoved", before.primary !== null && !after.primary],
    ["totpAdded", missingFrom(totp(before), totp(after))],
    ["totpRemoved", missingFrom(totp(after), totp(before))],
    ["backupCodesCreated", hasBackupCodes && replaced.backupCodes],
    ["backupCodesRemoved", Boolean(before.primary?.backupCodes) && !hasBackupCodes],
    ["sshKeysAdded", missingFrom(sshKeys(before), sshKeys(after))],
    ["sshKeysRemoved", missingFrom(sshKeys(after), sshKeys(before))],
    ["unixPasswordChanged", after.hasUnixPassword && replaced.unixPassword],
    ["unixPasswordRemoved", before.hasUnixPassword && !after.hasUnixPassword],
  ];
  return all
    .map(([kind, count]) => ({ kind, count: Number(count) }))
    .filter(({ count }) => count > 0);
}
