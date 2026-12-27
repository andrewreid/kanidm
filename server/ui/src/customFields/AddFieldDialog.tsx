import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { addCustomField, isGone, isNameTaken } from "@/api/customFields";
import { ActionDialog } from "@/administration/ActionDialog";
import { Field } from "@/components/Field";
import { AccessFields } from "./AccessFields";
import type { AccessDraft } from "./describe";
import { FIELD_NAME, nameFor } from "./names";
import { useLabelCheck } from "./texts";

/** Adds a custom field, and goes to its page. */
export function AddFieldDialog({
  firstLabel,
  onClose,
}: {
  /** Whether servers with an older version don't know labels yet. */
  firstLabel: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const checkLabel = useLabelCheck();
  const [enteredLabel, setLabel] = useState("");
  const label = enteredLabel.trim();
  // Null for as long as the name follows the label.
  const [enteredName, setName] = useState<string | null>(null);
  const name = enteredName ?? nameFor(label);
  const [access, setAccess] = useState<AccessDraft>({ group: "", own: "hidden" });
  const text = t("fields.addText");
  return (
    <ActionDialog
      title={t("fields.newTitle")}
      description={firstLabel ? `${text} ${t("fields.upgradeFirst")}` : text}
      action={t("fields.addAction")}
      change={async () => {
        try {
          return await addCustomField({ name: name.trim(), label, access });
        } catch (error) {
          if (isGone(error)) {
            setAccess({ ...access, group: "" });
          }
          throw error;
        }
      }}
      done={t("entries.added")}
      refused={t("fields.addRefused")}
      unconfirmed={t("fields.maybeAdded", { label })}
      check={() => ({
        label: checkLabel(label),
        name: FIELD_NAME.test(name.trim()) ? null : t("fields.enterName"),
        group: access.group ? null : t("fields.enterGroup"),
      })}
      problemsOf={(error) => ({
        name: isNameTaken(error) ? t("profile.taken") : null,
        group: isGone(error) ? t("fields.groupGone") : null,
      })}
      onDone={() =>
        // The dialog keeps the user here until this is done.
        navigate({ to: "/custom-fields/$name", params: { name: name.trim() }, ignoreBlocker: true })
      }
      onClose={onClose}
    >
      {({ problems, isPending }) => (
        <>
          <Field
            label={t("fields.label")}
            hint={t("fields.labelHint")}
            error={problems["label"]}
            name="label"
            autoComplete="off"
            readOnly={isPending}
            value={enteredLabel}
            onChange={(event) => setLabel(event.target.value)}
          />
          <Field
            label={t("entries.name")}
            hint={t("fields.nameHint")}
            error={problems["name"]}
            name="name"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={isPending}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <AccessFields
            access={access}
            noGroup={t("fields.chooseGroup")}
            error={problems["group"]}
            isPending={isPending}
            onChange={(change) => setAccess({ ...access, ...change })}
          />
        </>
      )}
    </ActionDialog>
  );
}
