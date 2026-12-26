import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isUnknownName, removeMember } from "@/api/administration";
import type { Reference } from "@/api/entry";
import { ApiError } from "@/api/request";
import { ActionDialog } from "./ActionDialog";
import { NameField } from "./NameField";

/** What the user entered is not the name of anything. */
export const isUnknown = (error: Error) =>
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
  const [name, setName] = useState("");
  return (
    <ActionDialog
      title={title}
      description={description}
      action={t("actions.add")}
      change={() => add(name.trim())}
      done={t("entries.added")}
      refused={t("groups.membersRefused")}
      check={() => ({ name: name.trim() ? null : t("credentials.enterName") })}
      problemsOf={(error) => {
        if (error instanceof DynamicGroupError) {
          return { name: t("groups.dynamic") };
        }
        return { name: isUnknown(error) ? unknown : null };
      }}
      onClose={onClose}
    >
      {({ problems, isPending }) => (
        <NameField
          type={type}
          exclude={exclude}
          label={label}
          {...(hint && { hint })}
          error={problems["name"]}
          name="name"
          readOnly={isPending}
          value={name}
          onValueChange={setName}
        />
      )}
    </ActionDialog>
  );
}

export function RemoveMembershipDialog({
  group,
  member,
  text,
  onClose,
}: {
  group: { uuid: string; title: string };
  member: { uuid: string; title: string };
  /** What the member loses. */
  text: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ActionDialog
      title={t("groups.removeTitle", { member: member.title, group: group.title })}
      description={text}
      action={t("actions.remove")}
      isDestructive
      change={() => removeMember(group.uuid, member.uuid)}
      done={t("entries.removed")}
      refused={t("groups.membersRefused")}
      onClose={onClose}
    />
  );
}
