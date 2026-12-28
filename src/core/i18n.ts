import { IT } from "./it.ts";

export type Language = "en" | "it";
export type LanguageChoice = Language | "auto";
export const LANGUAGES: Record<Language, string> = { en: "English", it: "Italiano" };

const languageOf = (locale: string | undefined): Language => (/^it\b/i.test(locale ?? "") ? "it" : "en");
/** The page says its own language; elsewhere it is the system's until the settings are read. */
let system = languageOf(typeof document === "undefined" ? Intl.DateTimeFormat().resolvedOptions().locale : document.documentElement.lang);
let current: Language = system;

export const language = (): Language => current;
export function setLanguage(choice: LanguageChoice): void { current = choice === "auto" ? system : choice; }
/** What "auto" stands for, where the system says it better than the runtime does. */
export function setSystemLocale(locale: string): void { system = languageOf(locale); }

/** Text already written in English, such as the label of an option, in the user's language. */
export const tr = (text: string): string => (current === "it" && Object.hasOwn(IT, text) ? IT[text]! : text);

/** t`Loading ${name}`: the English text is the key, so the code reads as what it says. */
export function t(parts: TemplateStringsArray, ...values: unknown[]): string {
  const key = parts.reduce((a, p, i) => `${a}{${i - 1}}${p}`);
  return tr(key).replace(/\{(\d+)\}/g, (all, i) => (Number(i) < values.length ? String(values[Number(i)]) : all));
}

/** A number as the user's language writes it. */
export const decimal = (n: number, digits = 1): string => n.toLocaleString(current, { minimumFractionDigits: digits, maximumFractionDigits: digits });
