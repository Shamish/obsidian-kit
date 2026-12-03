import ru from "./ru.json";

export type Locale = "en" | "ru";
export type Message = keyof typeof ru;

export function resolveLocale(preference?: string, system = Intl.DateTimeFormat().resolvedOptions().locale): Locale {
  const tag = preference && preference !== "auto" ? preference : system;
  return /^ru(?:[-_.]|$)/i.test(tag) ? "ru" : "en";
}

export function translate(locale: Locale, key: Message, ...values: unknown[]): string {
  const message = locale === "ru" ? ru[key] : key;
  // Replace once so user text containing braces or dollar signs is never reinterpreted.
  return message.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));
}

export function isMessage(value: string): value is Message {
  return Object.hasOwn(ru, value);
}
