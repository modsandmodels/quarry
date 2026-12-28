/** The messages the tests expect are the Italian ones, whatever the computer speaks: this way the translation is tried too. */
import { setLanguage, setSystemLocale } from "../src/core/i18n.ts";
setSystemLocale("it-IT");
setLanguage("auto");
