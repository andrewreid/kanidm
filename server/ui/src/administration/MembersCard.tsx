import { addMember } from "@/api/administration";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isDynamic, titleOf } from "@/entry/describe";
import { listQuery } from "@/entry/queries";
import type { EntryState } from "./EntryPage";
import { LinksCard, linkTitle, type LinkedEntry } from "./LinksCard";
import { AddButton } from "./RowsCard";
import { AddMembershipDialog, RemoveMembershipDialog } from "./membership";
import { useDialog } from "./useDialog";

/** The direct members of a group. */
export function MembersCard({ state }: { state: EntryState }) {
  const { entry: group } = state;
  const { t } = useTranslation();
  // This only has the members that the user can see. The group has the names of all of them.
  const { data } = useQuery(listQuery("any", { filter: `directmemberof eq "${group.uuid}"` }));
  const visible = new Map((data?.entries ?? []).map((entry) => [entry.uuid, entry]));
  const isAutomatic = isDynamic(group);
  const { dialog, isOffered, open, close } = useDialog<LinkedEntry | "add">(
    state,
    group.canChange("member"),
    t("groups.membersDenied"),
  );
  const canChange = !isAutomatic && isOffered;
  const links = group.members.map((reference) => ({
    reference,
    entry: visible.get(reference.uuid) ?? null,
    canRemove: canChange,
  }));
  const title = titleOf(group);
  const count = { count: links.length };
  return (
    <>
      <LinksCard
        title={isAutomatic ? t("groups.members") : t("groups.directMembers")}
        description={
          isAutomatic ? t("groups.membersByServer", count) : t("groups.memberCount", count)
        }
        addButton={
          canChange && <AddButton onClick={() => open("add")}>{t("groups.addMember")}</AddButton>
        }
        links={links}
        subtitle={({ texts }) => (texts.displayname ? texts.name : undefined)}
        hasKinds
        searchLabel={t("groups.searchMembers")}
        noMatches={(text) => t("groups.noMemberMatches", { text })}
        none={
          isAutomatic || group.canSee("member") ? t("groups.noMembers") : t("groups.membersHidden")
        }
        onRemove={open}
      />
      {dialog === "add" && (
        <AddMembershipDialog
          title={t("groups.addMemberTitle")}
          description={t("groups.addMemberText", { name: title })}
          label={t("entries.name")}
          hint={t("groups.memberHint")}
          type="any"
          unknown={t("entries.unknownName")}
          exclude={[group, ...group.members]}
          add={(member) => addMember(group.uuid, member)}
          onClose={close}
        />
      )}
      {dialog !== null && dialog !== "add" && (
        <RemoveMembershipDialog
          group={{ uuid: group.uuid, title }}
          member={{ uuid: dialog.reference.uuid, title: linkTitle(dialog) }}
          text={t("groups.removeText")}
          onClose={close}
        />
      )}
    </>
  );
}
