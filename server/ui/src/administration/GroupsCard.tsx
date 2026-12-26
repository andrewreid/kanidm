import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { addMember } from "@/api/administration";
import { getEntry, type Entry } from "@/api/entry";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/Toast";
import { isDynamic } from "@/entry/describe";
import { administrationQuery, listQuery } from "@/entry/queries";
import { useWhenUnlocked } from "@/entry/useWhenUnlocked";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { useSession } from "@/session/SessionGate";
import { LinksCard, linkTitle, type LinkedEntry } from "./LinksCard";
import { AddMembershipDialog, DynamicGroupError, RemoveMembershipDialog } from "./membership";

async function addToGroup(name: string, member: string) {
  const group = await getEntry("group", name);
  if (isDynamic(group)) {
    throw new DynamicGroupError();
  }
  await addMember(group.uuid, member);
}

/** The groups that a person was added to. Changing them is up to who can change each group. */
export function GroupsCard({ person, title }: { person: Entry; title: string }) {
  const { t } = useTranslation();
  const say = useSay();
  const session = useSession();
  const administration = useQuery(administrationQuery);
  const canSeeGroups = administration.data?.group.view ?? false;
  const query = useQuery({
    ...listQuery(
      "group",
      { filter: `member eq "${person.uuid}" or dynmember eq "${person.uuid}"` },
      session,
    ),
    enabled: canSeeGroups,
  });
  const [dialog, setDialog] = useState<LinkedEntry | "add" | null>(null);
  const isCurrent = !query.isPlaceholderData && !query.isPending;
  const isKnown = session.privilege.state === "active" && isCurrent;
  const visible = new Map((query.data?.entries ?? []).map((group) => [group.uuid, group]));
  const references = new Map(person.groups.map((group) => [group.uuid, group]));
  for (const { uuid, texts } of visible.values()) {
    references.set(uuid, { uuid, value: texts.spn ?? texts.name ?? uuid });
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

  const description = t("groups.ofPerson", { name: title });
  const close = () => setDialog(null);
  return (
    <>
      <LinksCard
        title={t("groups.title")}
        description={canSeeGroups ? description : `${description} ${t("groups.ofPersonFixed")}`}
        addButton={
          canSeeGroups && (
            <Button variant="outline" onClick={() => ask("add")}>
              <PlusIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
              {t("groups.addTo")}
            </Button>
          )
        }
        links={links}
        subtitle={({ texts }) => texts.description}
        searchLabel={t("groups.searchOfPerson")}
        noMatches={(text) => t("groups.noMatches", { text })}
        none={
          canSeeGroups || person.canSee("directmemberof")
            ? t("groups.noneOfPerson")
            : t("groups.ofPersonDenied")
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
          add={(name) => addToGroup(name, person.uuid)}
          onClose={close}
        />
      )}
      {dialog !== null && dialog !== "add" && (
        <RemoveMembershipDialog
          group={{ uuid: dialog.reference.uuid, title: linkTitle(dialog) }}
          member={{ uuid: person.uuid, title }}
          onClose={close}
        />
      )}
    </>
  );
}
