import { addMember } from "@/api/administration";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/Toast";
import { isDynamic, titleOf } from "@/entry/describe";
import { listQuery } from "@/entry/queries";
import { useWhenUnlocked } from "@/entry/useWhenUnlocked";
import type { EntryState } from "./EntryPage";
import { LinksCard, linkTitle, type LinkedEntry } from "./LinksCard";
import { AddMembershipDialog, RemoveMembershipDialog } from "./membership";

/** The direct members of a group. */
export function MembersCard({
  state: { entry: group, isCurrent, isKnown },
}: {
  state: EntryState;
}) {
  const { t } = useTranslation();
  const say = useSay();
  // This only has the members that the user can see. The group has the names of all of them.
  const { data } = useQuery(listQuery("any", { filter: `directmemberof eq "${group.uuid}"` }));
  const [dialog, setDialog] = useState<LinkedEntry | "add" | null>(null);
  const visible = new Map((data?.entries ?? []).map((entry) => [entry.uuid, entry]));
  const isAutomatic = isDynamic(group);
  const canChange = !isAutomatic && (!isKnown || group.canChange("member"));
  const links = group.members.map((reference) => ({
    reference,
    entry: visible.get(reference.uuid) ?? null,
    canRemove: canChange,
  }));
  const ask = useWhenUnlocked(isCurrent, (action: LinkedEntry | "add") =>
    group.canChange("member") ? setDialog(action) : say(t("groups.membersDenied")),
  );
  const title = titleOf(group);
  const close = () => setDialog(null);
  const count = { count: links.length };
  return (
    <>
      <LinksCard
        title={isAutomatic ? t("groups.members") : t("groups.directMembers")}
        description={
          isAutomatic ? t("groups.membersByServer", count) : t("groups.memberCount", count)
        }
        addButton={
          canChange && (
            <Button variant="outline" onClick={() => ask("add")}>
              <PlusIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
              {t("groups.addMember")}
            </Button>
          )
        }
        links={links}
        subtitle={({ texts }) => (texts.displayname ? texts.name : undefined)}
        hasKinds
        searchLabel={t("groups.searchMembers")}
        noMatches={(text) => t("groups.noMemberMatches", { text })}
        none={
          isAutomatic || group.canSee("member") ? t("groups.noMembers") : t("groups.membersHidden")
        }
        onRemove={ask}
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
          onClose={close}
        />
      )}
    </>
  );
}
