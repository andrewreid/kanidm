import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CustomFields, Definition } from "@/api/customFields";
import { shortName } from "@/api/entry";
import { PageHeader } from "@/administration/PageHeader";
import {
  ListTable,
  NewButton,
  NoMatches,
  Notice,
  Problem,
  SearchBar,
  useSearch,
} from "@/administration/listParts";
import { Card } from "@/components/Card";
import { AddFieldDialog } from "@/customFields/AddFieldDialog";
import { MAX_FIELDS, canAdd, titleOf } from "@/customFields/describe";
import { administrationQuery, customFieldsQuery, isOffered } from "@/entry/queries";
import { useWhenUnlocked } from "@/entry/useWhenUnlocked";
import { InfoNote } from "@/layout/Note";
import { useSession } from "@/session/SessionGate";

/** The custom fields of people. */
export function CustomFieldsPage() {
  const { t } = useTranslation();
  const administration = useQuery(administrationQuery);
  const access = administration.data?.custom_field;
  const canView = isOffered(access);
  const list = useQuery({ ...customFieldsQuery(useSession()), enabled: canView });
  const { data } = list;
  const [isAdding, setIsAdding] = useState(false);
  const add = useWhenUnlocked(true, () => setIsAdding(true));
  const note = useNote(canView ? data : undefined);
  const { error, refetch } = canView ? list : administration;
  return (
    <>
      <PageHeader title={t("fields.title")} subtitle={t("fields.description")}>
        {canView && data && canAdd(data) && (
          <NewButton onClick={() => add(null)}>{t("fields.new")}</NewButton>
        )}
      </PageHeader>
      {note && <InfoNote>{note}</InfoNote>}
      <Card className="overflow-hidden p-0">
        {canView && data ? (
          <Fields {...data} isOld={list.isPlaceholderData} />
        ) : (
          <Problem
            texts={{ failed: t("fields.failed"), denied: t("fields.denied") }}
            isDenied={access !== undefined && !canView}
            error={error}
            onRetry={() => void refetch()}
          />
        )}
      </Card>
      {isAdding && (
        <AddFieldDialog
          firstLabel={data?.publication?.firstLabel ?? false}
          onClose={() => setIsAdding(false)}
        />
      )}
    </>
  );
}

/** Why the user can't add or relabel fields here. */
function useNote(list: CustomFields | undefined): string | null {
  const { t } = useTranslation();
  if (!list?.publication) {
    return null;
  }
  const { fields, publication } = list;
  const withAccess = (text: string) =>
    publication.canGrant ? `${text} ${t("fields.canChangeAccess")}` : text;
  switch (publication.state) {
    case "elsewhere":
      return withAccess(t("fields.elsewhere", { publisher: publication.publisher }));
    case "paused":
      return withAccess(t("fields.paused"));
    case "unset":
      // An empty list says this itself.
      return fields.length > 0 ? t("fields.notSetUpText") : null;
    case "ready":
      return fields.length >= MAX_FIELDS ? t("fields.full") : null;
  }
}

function Fields({ fields, publication, isOld }: CustomFields & { isOld: boolean }) {
  const { t } = useTranslation();
  const search = useSearch();
  const { searched } = search;
  const columns = useAccessColumns(fields);
  const matches = fields
    .filter(({ name, label }) =>
      [name, label].some((text) => text?.toLowerCase().includes(searched.toLowerCase())),
    )
    .toSorted((a, b) => titleOf(a).localeCompare(titleOf(b)));
  const total = matches.length;
  const isNotSetUp = publication?.state === "unset";
  return (
    <>
      <SearchBar label={t("fields.search")} search={search} />
      {total > 0 && (
        <ListTable
          rows={matches}
          keyOf={({ uuid }) => uuid}
          renderName={(field) => (
            <>
              <Link
                to="/custom-fields/$name"
                params={{ name: field.name }}
                className="font-medium text-link hover:underline"
              >
                {titleOf(field)}
              </Link>
              {field.label && <p className="text-muted-foreground">{field.name}</p>}
            </>
          )}
          columns={columns}
          isOld={isOld}
        />
      )}
      {total === 0 && fields.length > 0 && <NoMatches search={search} />}
      {fields.length === 0 && (
        <Notice
          title={isNotSetUp ? t("fields.notSetUp") : t("fields.none")}
          text={isNotSetUp ? t("fields.notSetUpText") : t("entries.noneText")}
        />
      )}
      <output className="sr-only">
        {total > 0 && t("entries.range", { first: 1, last: total, total })}
      </output>
    </>
  );
}

/** None if the user can't see who has access to any field. */
function useAccessColumns(fields: Definition[]) {
  const { t } = useTranslation();
  if (fields.every(({ access }) => access === null)) {
    return [];
  }
  const own = {
    hidden: t("fields.ownHidden"),
    shown: t("fields.ownShown"),
    changeable: t("fields.ownChangeableShort"),
  };
  return [
    {
      key: "group",
      title: t("fields.group"),
      cell: ({ access }: Definition) => {
        const group = access?.group ? shortName(access.group.value) : t("fields.nobody");
        return access && (access.others.length > 0 ? t("fields.groupAndOthers", { group }) : group);
      },
    },
    {
      key: "own",
      title: t("fields.ownColumn"),
      cell: ({ access }: Definition) => access && own[access.own],
    },
  ];
}
