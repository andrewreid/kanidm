import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { changeCustomField, isGone, type Definition, type FieldChanges } from "@/api/customFields";
import type { Problems } from "@/administration/ActionDialog";
import { Field } from "@/components/Field";
import { useSay } from "@/components/Toast";
import { ChangeError } from "@/entry/ChangeError";
import { SaveForm } from "@/entry/SaveForm";
import { refreshCustomFields } from "@/entry/queries";
import { useChange } from "@/entry/useChange";
import { AccessFields } from "./AccessFields";
import { changesOf, draftOf } from "./describe";
import { useLabelCheck } from "./texts";

/** What the form begins with, and what the user can change in it. */
export interface EditedField {
  field: Definition;
  canRelabel: boolean;
  canChangeAccess: boolean;
  /** Whether servers with an older version don't know labels yet. */
  firstLabel: boolean;
}

/** Change the label of a custom field and who has access to it. */
export function FieldForm({
  edited: { field, canRelabel, canChangeAccess, firstLabel },
  onClose,
}: {
  edited: EditedField;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const say = useSay();
  const client = useQueryClient();
  const checkLabel = useLabelCheck();
  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(() => draftOf(field));
  const [problems, setProblems] = useState<Problems>({});
  const change = useChange({
    change: (changes: FieldChanges) => changeCustomField(field.name, changes),
    onSuccess: async () => {
      // The answer does not have the field.
      await refreshCustomFields(client);
      onClose();
      say(t("profile.saved"));
    },
    onError: (error) => {
      if (isGone(error) && changesOf(field, draft).access?.group) {
        // Not nobody, which would be another choice.
        setDraft({ ...draft, group: draftOf(field).group });
        setProblems({ group: t("fields.groupGone") });
      }
    },
  });
  const { error, isLocked, isPending } = change;

  const save = () => {
    const changes = changesOf(field, draft);
    if (!isLocked && !isPending) {
      const label = changes.label === undefined ? null : checkLabel(changes.label);
      change.reset();
      setProblems({ label });
      if (label) {
        return;
      }
      if (Object.keys(changes).length === 0) {
        onClose();
        return;
      }
    }
    change.submit(changes);
  };

  return (
    <SaveForm
      form={form}
      change={change}
      note={
        error && !problems["group"] && <ChangeError error={error} refused={t("entries.refused")} />
      }
      errors={problems}
      onSubmit={save}
      onCancel={onClose}
    >
      {canRelabel && (
        <Field
          label={t("fields.label")}
          {...(firstLabel && { hint: t("fields.upgradeFirst") })}
          error={problems["label"]}
          name="label"
          autoComplete="off"
          readOnly={isPending}
          value={draft.label}
          onChange={(event) => setDraft({ ...draft, label: event.target.value })}
        />
      )}
      {canChangeAccess && (
        <AccessFields
          access={draft}
          noGroup={t("fields.nobody")}
          current={field.access?.group ?? null}
          error={problems["group"]}
          isPending={isPending}
          onChange={(access) => setDraft({ ...draft, ...access })}
        />
      )}
    </SaveForm>
  );
}
