import { useTranslation } from "react-i18next";
import type { Entry } from "@/api/entry";
import { ListPage } from "@/administration/ListPage";
import { ValidityBadge } from "@/administration/ValidityBadge";
import { useDisplayNameField, useMailField, useNameField } from "@/entry/fields";

const mainMail = ({ mail }: Entry) => mail[0]?.value;
const validity = (person: Entry) => <ValidityBadge person={person} />;

/** The people that the user can see. */
export function PeoplePage() {
  const { t } = useTranslation();
  const mail = useMailField(t("people.newMailHint"));
  const fields = [
    useDisplayNameField(),
    useNameField({ label: t("profile.username"), hint: t("entries.newNameHint") }),
    { ...mail, label: t("people.newMail"), taken: t("people.mailTaken") },
  ];
  return (
    <ListPage
      type="person"
      title={t("people.title")}
      newLabel={t("people.new")}
      search={{
        name: t("people.searchUsername"),
        attribute: "displayname",
        both: t("people.search"),
      }}
      texts={{
        none: t("people.none"),
        failed: t("people.failed"),
        denied: t("people.denied"),
        tooMany: t("people.tooMany"),
      }}
      subtitle={({ texts }) => (texts.displayname ? texts.name : undefined)}
      columns={[
        {
          attribute: "mail",
          title: t("people.mail"),
          cell: mainMail,
        },
        {
          attribute: "account_expire",
          title: t("people.status"),
          cell: validity,
        },
      ]}
      creation={{ description: t("people.newText"), fields, refused: t("people.createRefused") }}
    />
  );
}
