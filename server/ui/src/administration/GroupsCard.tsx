import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { addMember } from "@/api/administration";
import { getEntry, type Entry } from "@/api/entry";
import { useSay } from "@/components/Toast";
import { isDynamic } from "@/entry/describe";
import { administrationQuery, listQuery } from "@/entry/queries";
import { useWhenUnlocked } from "@/entry/useWhenUnlocked";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { useSession } from "@/session/SessionGate";
import { LinksCard, linkTitle, type LinkedEntry } from "./LinksCard";
import { AddButton } from "./RowsCard";
import { AddMembershipDialog, DynamicGroupError, RemoveMembershipDialog } from "./membership";

async function addToGroup(name: string, member: string) {
  const group = await getEntry("group", name);
  if (isDynamic(group)) {
    throw new DynamicGroupError();
  }
  await addMember(group.uuid, member);
}

/** The groups that an entry was added to. Changing them is up to who can change each group. */
export function GroupsCard({
  entry: member,
  title,
  texts,
}: {
  entry: Entry;
  title: string;
  texts: {
    description: string;
    /** Shown if the user can't see the groups. */
    denied: string;
    removeText: string;
  };
}) {
  const { t } = useTranslation();
  const say = useSay();
  const session = useSession();
  const administration = useQuery(administrationQuery);
  const canSeeGroups = administration.data?.group.view ?? false;
  const query = useQuery({
    ...listQuery(
      "group",
      { filter: `member eq "${member.uuid}" or dynmember eq "${member.uuid}"` },
      session,
    ),
    enabled: canSeeGroups,
  });
  const [dialog, setDialog] = useState<LinkedEntry | "add" | null>(null);
  const isCurrent = !query.isPlaceholderData && !query.isPending;
  const isKnown = session.privilege.state === "active" && isCurrent;
  const visible = new Map((query.data?.entries ?? []).map((group) => [group.uuid, group]));
  const references = new Map(member.groups.map((group) => [group.uuid, group]));
  for (const { uuid, texts: names } of visible.values()) {
    references.set(uuid, { uuid, value: names.spn ?? names.name ?? uuid });
  }
  const links = [...references.values()].map((reference): LinkedEntry => {
    const entry = visible.get(reference.uuid) ?? null;
    return {
      reference,
      entry,
      canRemove: entry !== null && !isDynamic(entry) && (!isKnown || entry.canChange("member")),
    };
  });
  const ask = useWhenUnlocked(isCurrent, (action: string) => {
    const link = links.find(({ reference }) => reference.uuid === action);
    if (action === "add") {
      setDialog("add");
    } else if (link?.canRemove) {
      setDialog(link);
    } else {
      say(t("groups.membersDenied"));
    }
  });

  if (!administration.data || (canSeeGroups && !query.data)) {
    const { error, refetch } = administration.data ? query : administration;
    return error ? <LoadError error={error} onRetry={() => void refetch()} /> : <LoadingCard />;
  }

  const close = () => setDialog(null);
  return (
    <>
      <LinksCard
        title={t("groups.title")}
        description={
          canSeeGroups ? texts.description : `${texts.description} ${t("groups.ofEntryFixed")}`
        }
        addButton={
          canSeeGroups && <AddButton onClick={() => ask("add")}>{t("groups.addTo")}</AddButton>
        }
        links={links}
        subtitle={(group) => group.texts.description}
        searchLabel={t("groups.searchOfEntry")}
        noMatches={(text) => t("groups.noMatches", { text })}
        none={
          canSeeGroups || member.canSee("directmemberof") ? t("groups.noneOfEntry") : texts.denied
        }
        onRemove={({ reference }) => ask(reference.uuid)}
      />
      {dialog === "add" && (
        <AddMembershipDialog
          title={t("groups.addToTitle")}
          description={t("groups.addToText", { name: title })}
          label={t("groups.kind")}
          type="group"
          unknown={t("groups.unknown")}
          exclude={links.map(({ reference }) => reference)}
          add={(name) => addToGroup(name, member.uuid)}
          onClose={close}
        />
      )}
      {dialog !== null && dialog !== "add" && (
        <RemoveMembershipDialog
          group={{ uuid: dialog.reference.uuid, title: linkTitle(dialog) }}
          member={{ uuid: member.uuid, title }}
          text={texts.removeText}
          onClose={close}
        />
      )}
    </>
  );
}
