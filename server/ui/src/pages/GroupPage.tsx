import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EntryHeader, EntryPage, UuidDetail, type EntryState } from "@/administration/EntryPage";
import { MembersCard } from "@/administration/MembersCard";
import { useManagerField } from "@/administration/managerField";
import { Badge } from "@/components/Badge";
import { DetailsCard } from "@/entry/DetailsCard";
import { isBuiltIn, isDynamic, isSynced, titleOf } from "@/entry/describe";
import { customFields, useDescriptionField, useMailField, useNameField } from "@/entry/fields";

export function GroupPage({ id }: { id: string }) {
  const { t } = useTranslation();
  return (
    <EntryPage
      type="group"
      id={id}
      missing={{
        title: t("groups.missing"),
        text: t("groups.missingText"),
        back: t("groups.goToList"),
      }}
    >
      {(state) => <Group state={state} />}
    </EntryPage>
  );
}

function Group({ state }: { state: EntryState }) {
  const { t } = useTranslation();
  const [isEditing, setIsEditing] = useState(false);
  const { entry: group, isCurrent, isKnown } = state;
  const fields = [
    useNameField({ label: t("entries.name"), hint: t("groups.nameHint") }),
    useDescriptionField(),
    useMailField(t("groups.mailHint")),
    useManagerField(t("groups.managedByHint")),
    ...customFields(group.customFields),
  ];

  let badge = null;
  let notice;
  if (isSynced(group)) {
    badge = t("entries.managedElsewhere");
    notice = t("groups.synced");
  } else if (isBuiltIn(group)) {
    badge = t("groups.builtInBadge");
    if (isDynamic(group)) {
      notice = t("groups.dynamicNotice");
    } else {
      notice = t("groups.builtInNotice");
      if (isKnown && group.canChange("member")) {
        notice = `${notice} ${t("groups.builtInMembers")}`;
      }
    }
  }
  return (
    <>
      <EntryHeader
        type="group"
        state={state}
        title={titleOf(group)}
        subtitle={group.texts.description}
        badge={badge && <Badge>{badge}</Badge>}
        canDelete={!notice && !isEditing}
        texts={{
          deleteText: t("groups.deleteText"),
          deleteDenied: t("groups.deleteDenied"),
          inUse: t("groups.inUse"),
        }}
      />
      <DetailsCard
        entry={group}
        isCurrent={isCurrent}
        title={t("entries.details")}
        fields={fields}
        fixed={t("entries.fixed")}
        refused={t("entries.refused")}
        notice={notice}
        onEditing={setIsEditing}
      >
        <UuidDetail uuid={group.uuid} />
      </DetailsCard>
      <MembersCard state={state} />
    </>
  );
}
