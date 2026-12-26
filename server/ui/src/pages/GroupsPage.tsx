import { useTranslation } from "react-i18next";
import { ListPage } from "@/administration/ListPage";
import { useDescriptionField, useNameField } from "@/entry/fields";
import { isBuiltIn } from "@/entry/describe";
import { usePageView } from "@/layout/usePageView";

/** The groups that the user can see. */
export function GroupsPage() {
  const { t } = useTranslation();
  const [{ hasBuiltIn = false }, setView] = usePageView();
  const fields = [
    useNameField({ label: t("entries.name"), hint: t("entries.newNameHint") }),
    useDescriptionField(),
  ];
  return (
    <ListPage
      type="group"
      title={t("groups.title")}
      newLabel={t("groups.new")}
      search={{ name: t("groups.searchName"), attribute: "description", both: t("groups.search") }}
      texts={{
        none: t("groups.none"),
        failed: t("groups.failed"),
        denied: t("groups.denied"),
        tooMany: t("groups.tooMany"),
      }}
      filter={hasBuiltIn ? undefined : 'not (class eq "builtin")'}
      subtitle={(group) => (isBuiltIn(group) ? t("groups.builtIn") : undefined)}
      columns={[
        {
          attribute: "description",
          title: t("entries.description"),
          cell: ({ texts }) => texts.description,
        },
        {
          attribute: "entry_managed_by",
          title: t("groups.managedBy"),
          cell: ({ texts }) => texts.entry_managed_by,
        },
      ]}
      options={
        <label className="inline-flex min-h-10 cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            className="size-4.5 accent-primary"
            checked={hasBuiltIn}
            onChange={(event) => setView({ hasBuiltIn: event.target.checked, page: 0 })}
          />
          {t("groups.showBuiltIn")}
        </label>
      }
      creation={{ description: t("groups.newText"), fields, refused: t("groups.createRefused") }}
    />
  );
}
