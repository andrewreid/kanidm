import { defineConfig } from "i18next-cli";

export default defineConfig({
  locales: ["en"],
  extract: {
    input: ["src/**/*.{ts,tsx}"],
    ignore: ["src/**/*.test.ts"],
    output: "src/messages/{{language}}/{{namespace}}.json",
    defaultNS: "common",
  },
  lint: {
    checkConcatenation: "error",
  },
});
