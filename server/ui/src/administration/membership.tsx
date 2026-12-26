import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isUnknownName, removeMember } from "@/api/administration";
import type { Reference } from "@/api/entry";
import { ApiError } from "@/api/request";
import { useSay } from "@/components/Toast";
import { ChangeError } from "@/entry/ChangeError";
import { useChange } from "@/entry/useChange";
import { ChangeDialog } from "./ChangeDialog";
import { NameField } from "./NameField";

/** The group or the member that the user entered. */
const isUnknown = (error: Error) =>
  isUnknownName(error) || (error instanceof ApiError && error.status === 404);

/** The server decides who is in this group. */
export class DynamicGroupError extends Error {
  constructor() {
    super("The members of this group can't be changed");
    this.name = "DynamicGroupError";
  }
}

/** Asks for the other half of a membership, which begins with either the group or the member. */
export function AddMembershipDialog({
  title,
  description,
  label,
  hint,
  type,
  unknown,
  exclude,
  add,
  onClose,
}: {
  title: string;
  description: string;
  label: string;
  hint?: string;
  type: "group" | "any";
  /** Shown if the name doesn't belong to anything. */
  unknown: string;
  exclude: Pick<Reference, "uuid">[];
  add: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const say = useSay();
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const change = useChange({
    change: add,
    onSuccess: () => {
      say(t("entries.added"));
      onClose();
    },
    onError: (error) => setProblem(problemOf(error)),
  });
  const problemOf = (error: Error) => {
    if (error instanceof DynamicGroupError) {
      return t("groups.dynamic");
    }
    return isUnknown(error) ? unknown : null;
  };
  const submit = () => {
    const value = name.trim();
    if (!value) {
      setProblem(t("credentials.enterName"));
      return;
    }
    setProblem(null);
    change.submit(value);
  };
  const { error } = change;
  return (
    <ChangeDialog
      title={title}
      description={description}
      action={t("actions.add")}
      change={change}
      note={
        error &&
        !problemOf(error) && <ChangeError error={error} refused={t("groups.membersRefused")} />
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <NameField
        type={type}
        exclude={exclude}
        label={label}
        {...(hint && { hint })}
        error={problem}
        name="name"
        readOnly={change.isPending}
        value={name}
        onValueChange={setName}
      />
    </ChangeDialog>
  );
}

export function RemoveMembershipDialog({
  group,
  member,
  onClose,
}: {
  group: { uuid: string; title: string };
  member: { uuid: string; title: string };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const say = useSay();
  const change = useChange({
    change: () => removeMember(group.uuid, member.uuid),
    onSuccess: () => {
      say(t("entries.removed"));
      onClose();
    },
  });
  return (
    <ChangeDialog
      title={t("groups.removeTitle", { member: member.title, group: group.title })}
      description={t("groups.removeText")}
      action={t("actions.remove")}
      isDestructive
      change={change}
      note={
        change.error && <ChangeError error={change.error} refused={t("groups.membersRefused")} />
      }
      onSubmit={() => change.submit(undefined)}
      onClose={onClose}
    />
  );
}
