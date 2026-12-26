import { useTranslation } from "react-i18next";
import type { Definition, Publication } from "@/api/customFields";
import { UuidDetail } from "@/administration/EntryPage";
import { ReferenceLink } from "@/administration/ReferenceLink";
import { Detail } from "@/entry/DetailsCard";
import { FormCard } from "@/entry/FormCard";
import { InfoNote } from "@/layout/Note";
import { useSession } from "@/session/SessionGate";
import { FieldForm, type EditedField } from "./FieldForm";
import { canChangeAccess, canRelabel } from "./describe";
import { useOwnTexts } from "./texts";

/** The details of a custom field, and a form to change them. */
export function FieldCard({
  field,
  publication,
  isCurrent,
}: {
  field: Definition;
  publication: Publication | null;
  /** Whether both are from after the last time that editing was unlocked or locked. */
  isCurrent: boolean;
}) {
  const { t } = useTranslation();
  const ownTexts = useOwnTexts();
  const { state } = useSession().privilege;
  const value: EditedField = {
    field,
    canRelabel: canRelabel(publication),
    canChangeAccess: canChangeAccess(publication, field),
    firstLabel: publication?.firstLabel ?? false,
  };
  let note = t("fields.fixed");
  if (publication?.state === "elsewhere" || publication?.state === "paused") {
    note =
      publication.state === "paused"
        ? t("fields.labelPaused")
        : t("fields.labelElsewhere", { publisher: publication.publisher });
    if (value.canChangeAccess) {
      note = `${note} ${t("fields.canChangeAccessOfOne")}`;
    }
  }
  return (
    <FormCard
      title={t("entries.details")}
      value={value}
      isCurrent={isCurrent}
      // Unlocking can't help somebody who doesn't administer the fields.
      isKnown={publication === null || (state === "active" && isCurrent)}
      canEdit={value.canRelabel || value.canChangeAccess}
      fixed={t("entries.fixed")}
    >
      {(edited, close) => {
        const { name, label, uuid, access } = edited?.field ?? field;
        return (
          <>
            <InfoNote>{note}</InfoNote>
            <dl>
              {!edited?.canRelabel && (
                <Detail name={t("fields.label")}>{label ?? t("profile.none")}</Detail>
              )}
              <Detail name={t("entries.name")}>{name}</Detail>
              {access && !edited?.canChangeAccess && (
                <>
                  <Detail name={t("fields.group")}>
                    {access.group ? <ReferenceLink reference={access.group} /> : t("fields.nobody")}
                  </Detail>
                  <Detail name={t("fields.own")}>{ownTexts[access.own]}</Detail>
                </>
              )}
              {access && access.others.length > 0 && (
                <Detail name={t("fields.others")}>
                  {t("fields.othersText", { names: access.others.join(", ") })}
                </Detail>
              )}
              {!edited && <UuidDetail uuid={uuid} />}
            </dl>
            {edited && <FieldForm edited={edited} onClose={close} />}
          </>
        );
      }}
    </FormCard>
  );
}
