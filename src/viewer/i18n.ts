import { isMessage, resolveLocale, translate, type Locale, type Message } from "../i18n/messages";

const locale = resolveLocale(typeof document === "undefined" ? "en" : document.documentElement.lang);
export function tr(key: Message, ...values: unknown[]): string {
  return translate(locale, key, ...values);
}

// Run once, before any user content or note titles enter the viewer.
export function localizeShell(doc: Document, language: Locale = locale) {
  if (language === "en") return;
  const elements = doc.querySelectorAll("title, header *, .empty-card *, #document, #save-state, #save-btn, #selection-label, #send-context-btn");
  for (const el of elements) {
    for (const attr of ["title", "aria-label", "placeholder"]) {
      const value = el.getAttribute(attr);
      if (value && isMessage(value)) el.setAttribute(attr, translate(language, value));
    }
    for (const node of el.childNodes) {
      if (node.nodeType !== 3) continue;
      const text = node.textContent ?? "";
      const key = text.trim();
      if (isMessage(key)) node.textContent = text.replace(key, () => translate(language, key));
    }
  }
}
