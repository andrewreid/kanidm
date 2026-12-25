import { createInstance } from "i18next";
import { initReactI18next } from "react-i18next";
import common from "@/messages/en/common.json";

// This makes a missing or misspelled key a type error.
declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    resources: { common: typeof common };
  }
}

export const i18n = createInstance({
  lng: "en",
  defaultNS: "common",
  resources: { en: { common } },
  // React escapes values.
  interpolation: { escapeValue: false },
});

void i18n.use(initReactI18next).init();
