import { mock } from "bun:test";
import { I18n } from "i18n-js";

import en from "@/translation/locales/en.json";

// Bun has neither Expo's device locales nor Metro's require.context.
const i18n = new I18n({ en });
mock.module("@/translation/use-translation", () => ({
  locale: "en",
  t: i18n.t.bind(i18n),
}));
