import { readSettings } from "./config";
import { resolveLocale, translate, type Message } from "../i18n/messages";

// UI resources and their revision hashes stay stable for the lifetime of this process.
export const locale = resolveLocale(process.env.OBSIDIAN_KIT_LOCALE || readSettings().locale);

export function tr(key: Message, ...values: unknown[]): string {
  return translate(locale, key, ...values);
}
