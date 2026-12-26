import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EntryHeader, EntryPage, UuidDetail, type EntryState } from "@/administration/EntryPage";
import { GroupsCard } from "@/administration/GroupsCard";
import { ResetCard } from "@/administration/ResetCard";
import { ValidityBadge } from "@/administration/ValidityBadge";
import { Badge } from "@/components/Badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DetailsCard } from "@/entry/DetailsCard";
import { LAST_LOCAL_INPUT, formatDateTime } from "@/entry/dates";
import { isSynced, titleOf } from "@/entry/describe";
import {
  customFields,
  useDescriptionField,
  useDisplayNameField,
  useMailField,
  useNameField,
  type TextField,
} from "@/entry/fields";
import { usePageView } from "@/layout/usePageView";
import { useSession } from "@/session/SessionGate";
import { refreshSession } from "@/session/queries";

export function PersonPage({ id }: { id: string }) {
  const { t } = useTranslation();
  return (
    <EntryPage
      type="person"
      id={id}
      missing={{
        title: t("people.missing"),
        text: t("people.missingText"),
        back: t("people.goToList"),
      }}
    >
      {(state) => <Person state={state} />}
    </EntryPage>
  );
}

function Person({ state }: { state: EntryState }) {
  const { t } = useTranslation();
  const { uuid } = useSession();
  const [{ tab = "details" }, setView] = usePageView();
  const [isEditing, setIsEditing] = useState(false);
  const { entry: person } = state;
  const title = titleOf(person);
  const isManagedElsewhere = isSynced(person);
  return (
    <>
      <EntryHeader
        type="person"
        state={state}
        title={title}
        subtitle={person.texts.spn}
        badge={
          isManagedElsewhere ? (
            <Badge>{t("entries.managedElsewhere")}</Badge>
          ) : (
            <ValidityBadge
              // New dates are compared to the time at which they were saved.
              key={`${person.texts.account_valid_from} ${person.texts.account_expire}`}
              person={person}
            />
          )
        }
        canDelete={!isManagedElsewhere && !isEditing && person.uuid !== uuid}
        texts={{ deleteText: t("people.deleteText"), deleteDenied: t("people.deleteDenied") }}
      />
      <Tabs value={tab} onValueChange={(next: string) => setView({ tab: next })}>
        <TabsList>
          <TabsTrigger value="details">{t("entries.details")}</TabsTrigger>
          <TabsTrigger value="groups">{t("groups.title")}</TabsTrigger>
          <TabsTrigger value="credentials">{t("credentials.title")}</TabsTrigger>
        </TabsList>
        {/* Changes that are not saved stay in the form. */}
        <TabsContent value="details" keepMounted className="data-hidden:hidden">
          <Details state={state} isSynced={isManagedElsewhere} onEditing={setIsEditing} />
        </TabsContent>
        <TabsContent value="groups">
          <GroupsCard person={person} title={title} />
        </TabsContent>
        <TabsContent value="credentials">
          <ResetCard state={state} title={title} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function Details({
  state: { entry: person, isCurrent },
  isSynced: isManagedElsewhere,
  onEditing,
}: {
  state: EntryState;
  isSynced: boolean;
  onEditing: (isEditing: boolean) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const session = useSession();
  const description = useDescriptionField();
  const fields = [
    useDisplayNameField(),
    useNameField({ label: t("profile.username"), hint: t("people.usernameHint") }),
    { attribute: "legalname", label: t("people.legalName") } satisfies TextField,
    useMailField(t("profile.mailHint")),
    ...(person.texts.description ? [description] : []),
    ...useValidityFields(),
    ...customFields(person.customFields),
  ];
  return (
    <DetailsCard
      entry={person}
      isCurrent={isCurrent}
      title={t("entries.details")}
      fields={fields}
      fixed={t("entries.fixed")}
      refused={t("entries.refused")}
      notice={isManagedElsewhere ? t("people.synced") : undefined}
      onSaved={(saved) => {
        if (saved.uuid === session.uuid) {
          // It has the names too. The person was saved, even if this fails.
          refreshSession(client).catch(() => null);
        }
      }}
      onEditing={onEditing}
    >
      <UuidDetail uuid={person.uuid} />
    </DetailsCard>
  );
}

function useValidityFields(): TextField[] {
  const { t } = useTranslation();
  const date = {
    input: { type: "datetime-local", max: LAST_LOCAL_INPUT },
    format: formatDateTime,
  } as const;
  return [
    {
      ...date,
      attribute: "account_valid_from",
      label: t("people.validFrom"),
      hint: t("people.validFromHint"),
      none: t("people.noStart"),
    },
    {
      ...date,
      attribute: "account_expire",
      label: t("people.validUntil"),
      hint: t("people.validUntilHint"),
      none: t("people.noEnd"),
      checkedWith: "account_valid_from",
      // Both are from the same kind of input, so the text has the same order as the time.
      check: (until, { account_valid_from: from }) =>
        from && until && until <= from ? t("people.endBeforeStart") : null,
    },
  ];
}
