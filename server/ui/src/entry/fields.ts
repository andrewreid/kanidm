import { useTranslation } from "react-i18next";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { USERNAME } from "@/account/formats";
import type { CustomField, Entry, TextAttribute } from "@/api/entry";
import { LAST_LOCAL_INPUT, formatDateTime } from "./dates";

export interface InputProps {
  label: string;
  hint?: string;
  error?: string | null | undefined;
  name: string;
  readOnly: boolean;
  value: string;
  onValueChange: (value: string) => void;
}

interface FieldTexts {
  label: string;
  hint?: string;
  /** Shown if somebody or something else has the value. */
  taken?: string;
}

interface Option {
  value: string;
  label: string;
}

/** How to show and change an attribute with one value. */
export interface TextField extends FieldTexts {
  attribute: TextAttribute;
  /** The label in a form, if it is another one. */
  inputLabel?: string;
  /** Shown if there is no value. */
  none?: string;
  input?: ComponentProps<"input">;
  /** The values to choose from. The first one applies if there is no value. */
  options?: [Option, ...Option[]];
  /** The value as it is easiest to read. */
  format?: (value: string, entry: Entry) => ReactNode;
  /** Used in place of a plain input. */
  Input?: ComponentType<InputProps>;
  /** The problem with a new value, if there is one. */
  check?: (value: string, texts: Entry["texts"]) => string | null;
  /** Another attribute that `check` depends on. */
  checkedWith?: TextAttribute;
}

export interface MailField extends FieldTexts {
  attribute: "mail";
}

/** In the order in which they are shown. In a form, the addresses are always last. */
export type EntryField = TextField | MailField;

export const isTextField = (field: EntryField): field is TextField => field.attribute !== "mail";

export function useDisplayNameField(): TextField {
  const { t } = useTranslation();
  return {
    attribute: "displayname",
    label: t("profile.displayName"),
    check: (value) => (value ? null : t("profile.enterDisplayName")),
  };
}

/** The name of an entry, which is unique. */
export function useNameField(texts: { label: string; hint: string }): TextField {
  const { t } = useTranslation();
  return {
    ...texts,
    attribute: "name",
    taken: t("profile.taken"),
    input: { autoCapitalize: "none", spellCheck: false },
    check: (value) => (USERNAME.test(value) ? null : t("profile.enterUsername")),
  };
}

export function useMailField(hint: string): MailField {
  const { t } = useTranslation();
  return { attribute: "mail", label: t("profile.mail"), hint, taken: t("profile.conflict") };
}

/** Custom fields in the order of what people see, which is the name of a field without a label. */
export const customFields = (names: CustomField[], labels?: Labels): TextField[] =>
  names
    .map((attribute) => ({ attribute, label: labels?.get(attribute) ?? attribute }))
    .toSorted((a, b) => a.label.localeCompare(b.label));

/** The labels of custom fields by their names. */
export type Labels = Map<string, string | null>;

export function useDescriptionField(): TextField {
  const { t } = useTranslation();
  return { attribute: "description", label: t("entries.description") };
}

/** From when and until when an account can be used. */
export function useValidityFields(untilHint: string): TextField[] {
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
      hint: untilHint,
      none: t("people.noEnd"),
      checkedWith: "account_valid_from",
      // Both are from the same kind of input, so the text has the same order as the time.
      check: (until, { account_valid_from: from }) =>
        from && until && until <= from ? t("people.endBeforeStart") : null,
    },
  ];
}
