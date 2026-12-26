import { useTranslation } from "react-i18next";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { USERNAME } from "@/account/formats";
import type { CustomField, Entry, TextAttribute } from "@/api/entry";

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

/** Custom fields only have a name so far. */
export const customFields = (names: CustomField[]): TextField[] =>
  names.map((attribute) => ({ attribute, label: attribute }));

export function useDescriptionField(): TextField {
  const { t } = useTranslation();
  return { attribute: "description", label: t("entries.description") };
}
