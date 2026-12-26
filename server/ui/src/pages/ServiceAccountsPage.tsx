import { useTranslation } from "react-i18next";
import { ListPage } from "@/administration/ListPage";
import { useDisplayNameField, useNameField } from "@/entry/fields";
import { useAccountManagerField } from "@/serviceAccounts/fields";

/** The service accounts that the user can see. */
export function ServiceAccountsPage() {
  const { t } = useTranslation();
  const fields = [
    useDisplayNameField(),
    useNameField({ label: t("entries.name"), hint: t("entries.newNameHint") }),
    useAccountManagerField(),
  ];
  return (
    <ListPage
      type="service_account"
      title={t("accounts.title")}
      newLabel={t("accounts.new")}
      search={{
        name: t("entries.name"),
        attribute: "displayname",
        both: t("accounts.search"),
      }}
      texts={{
        none: t("accounts.none"),
        failed: t("accounts.failed"),
        denied: t("accounts.denied"),
        tooMany: t("accounts.tooMany"),
      }}
      subtitle={({ texts }) => (texts.displayname ? texts.name : undefined)}
      columns={[
        {
          attribute: "entry_managed_by",
          title: t("groups.managedBy"),
          cell: ({ texts }) => texts.entry_managed_by,
        },
        {
          attribute: "api_token_session",
          title: t("accounts.tokens"),
          cell: ({ tokens }) => (tokens.length > 0 ? tokens.length : undefined),
        },
      ]}
      creation={{
        description: t("accounts.newText"),
        fields,
        refused: t("accounts.createRefused"),
        tab: "tokens",
      }}
    />
  );
}
