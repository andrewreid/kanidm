import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EntryHeader, EntryPage, UuidDetail, type EntryState } from "@/administration/EntryPage";
import { GroupsCard } from "@/administration/GroupsCard";
import { ValidityBadge } from "@/administration/ValidityBadge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DetailsCard } from "@/entry/DetailsCard";
import { isBuiltIn, titleOf } from "@/entry/describe";
import { useDisplayNameField, useMailField, useNameField, useValidityFields } from "@/entry/fields";
import { usePageView } from "@/layout/usePageView";
import { TokensCard } from "@/serviceAccounts/TokensCard";
import { useAccountManagerField } from "@/serviceAccounts/fields";

export function ServiceAccountPage({ id }: { id: string }) {
  const { t } = useTranslation();
  return (
    <EntryPage
      type="service_account"
      id={id}
      missing={{
        title: t("accounts.missing"),
        text: t("accounts.missingText"),
        back: t("accounts.goToList"),
      }}
    >
      {(state) => <Account state={state} />}
    </EntryPage>
  );
}

function Account({ state }: { state: EntryState }) {
  const { t } = useTranslation();
  const [{ tab = "details" }, setView] = usePageView();
  const [isEditing, setIsEditing] = useState(false);
  const { entry: account } = state;
  const title = titleOf(account);
  return (
    <>
      <EntryHeader
        type="service_account"
        state={state}
        title={title}
        subtitle={account.texts.spn}
        badge={
          <ValidityBadge
            // New dates are compared to the time at which they were saved.
            key={`${account.texts.account_valid_from} ${account.texts.account_expire}`}
            entry={account}
          />
        }
        canDelete={!isBuiltIn(account) && !isEditing}
        texts={{ deleteText: t("accounts.deleteText"), deleteDenied: t("accounts.deleteDenied") }}
      />
      <Tabs value={tab} onValueChange={(next: string) => setView({ tab: next })}>
        <TabsList>
          <TabsTrigger value="details">{t("entries.details")}</TabsTrigger>
          <TabsTrigger value="tokens">{t("accounts.tokens")}</TabsTrigger>
          <TabsTrigger value="groups">{t("groups.title")}</TabsTrigger>
        </TabsList>
        {/* Changes that are not saved stay in the form. */}
        <TabsContent value="details" keepMounted className="data-hidden:hidden">
          <Details state={state} onEditing={setIsEditing} />
        </TabsContent>
        <TabsContent value="tokens">
          <TokensCard state={state} />
        </TabsContent>
        <TabsContent value="groups">
          <GroupsCard
            entry={account}
            title={title}
            texts={{
              description: t("accounts.groups", { name: title }),
              denied: t("accounts.groupsDenied"),
              removeText: t("accounts.removeText"),
            }}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}

function Details({
  state: { entry: account, isCurrent },
  onEditing,
}: {
  state: EntryState;
  onEditing: (isEditing: boolean) => void;
}) {
  const { t } = useTranslation();
  const builtIn =
    account.texts.name === "anonymous" ? t("accounts.anonymous") : t("accounts.builtIn");
  const fields = [
    useDisplayNameField(),
    useNameField({ label: t("entries.name"), hint: t("accounts.nameHint") }),
    useAccountManagerField(),
    useMailField(t("profile.mailHint")),
    ...useValidityFields(t("accounts.validUntilHint")),
  ];
  return (
    <DetailsCard
      entry={account}
      isCurrent={isCurrent}
      title={t("entries.details")}
      fields={fields}
      fixed={t("entries.fixed")}
      refused={t("entries.refused")}
      notice={isBuiltIn(account) ? builtIn : undefined}
      // Some of the details of a built-in account can change.
      isFixed={false}
      onEditing={onEditing}
    >
      <UuidDetail uuid={account.uuid} />
    </DetailsCard>
  );
}
