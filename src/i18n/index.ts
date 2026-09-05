import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import pl from "./locales/pl.json";

// Polish is the only supported language today (audit H15) -- this sets up
// the i18next plumbing so UI strings can move out of components and into
// locale files incrementally, without changing what's actually displayed.
// Adding a second language later just means dropping in another locale
// file and adding it to `resources` below.
i18next.use(initReactI18next).init({
  lng: "pl",
  fallbackLng: "pl",
  resources: {
    pl: { translation: pl }
  },
  interpolation: {
    escapeValue: false
  },
  returnNull: false
});

export default i18next;
