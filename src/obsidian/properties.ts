import { tr } from "../core/i18n";
/** Read-only Obsidian property rows. Parsing and property types come from Obsidian. */
export function appendProperties(
  parent: HTMLElement,
  metadata: unknown,
  options: {
    icon(element: HTMLElement, name: string): void;
    type(key: string): string | undefined;
  },
): void {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    return;
  const entries = Object.entries(metadata);
  if (!entries.length) return;
  const doc = parent.ownerDocument;
  function element(tag: string, cls: string, text?: string) {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const container = element("div", "metadata-container");
  container.dataset.propertyCount = String(entries.length);
  container.dataset.previewProperties = "";
  // Properties are a direct child of the native reading sizer, outside el-* blocks.
  container.dataset.previewSection = "";
  const heading = element("div", "metadata-properties-heading");
  heading.setAttribute("role", "button");
  heading.setAttribute("aria-expanded", "true");
  heading.tabIndex = 0;
  const indicator = element("div", "collapse-indicator collapse-icon");
  options.icon(indicator, "chevron-down");
  heading.append(
    indicator,
    element("div", "metadata-properties-title", tr("Properties")),
  );
  const content = element("div", "metadata-content");
  const rows = element("div", "metadata-properties");
  content.append(rows);
  container.append(heading, content);
  const icons: Record<string, string> = {
    tags: "tags",
    aliases: "forward",
    multitext: "list",
    checkbox: "check-square",
    number: "hash",
    date: "calendar",
    datetime: "calendar-clock",
    text: "text",
  };
  const valueText = (value: unknown): string => {
    if (value == null) return "";
    if (value instanceof Date) return value.toISOString();
    return typeof value === "object"
      ? JSON.stringify(value, null, 2)
      : String(value);
  };
  function appendValue(target: HTMLElement, value: unknown) {
    const text = valueText(value);
    const wiki = /^\[\[([^\]]+)\]\]$/.exec(text);
    if (wiki) {
      const [destination, ...alias] = wiki[1].split("|");
      const link = element(
        "a",
        "internal-link",
        alias.join("|") || destination,
      );
      link.dataset.href = destination;
      link.setAttribute("href", destination);
      target.append(link);
    } else if (/^https?:\/\//i.test(text)) {
      const link = element("a", "external-link", text);
      link.setAttribute("href", text);
      target.append(link);
    } else target.textContent = text;
  }
  for (const [key, value] of entries) {
    const type =
      options.type(key) ||
      (key === "tags"
        ? "tags"
        : typeof value === "boolean"
          ? "checkbox"
          : typeof value === "number"
            ? "number"
            : Array.isArray(value)
              ? "multitext"
              : "text");
    const row = element("div", "metadata-property");
    row.dataset.propertyKey = key;
    const keyEl = element("div", "metadata-property-key");
    const icon = element("span", "metadata-property-icon");
    options.icon(icon, icons[type] || "text");
    keyEl.append(icon, element("span", "metadata-property-key-input", key));
    const valueEl = element("div", "metadata-property-value");
    valueEl.dataset.propertyType = type;
    if (Array.isArray(value)) {
      const list = element("div", "multi-select-container");
      for (const item of value) {
        const pill = element("div", "multi-select-pill");
        const text = element("div", "multi-select-pill-content");
        appendValue(text, item);
        pill.append(text);
        list.append(pill);
      }
      valueEl.append(list);
    } else if (typeof value === "boolean") {
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = value;
      checkbox.disabled = true;
      checkbox.setAttribute("aria-label", key);
      valueEl.append(checkbox);
    } else {
      const text = element("div", "metadata-input-longtext");
      appendValue(text, value);
      valueEl.append(text);
    }
    row.append(keyEl, valueEl);
    rows.append(row);
  }
  parent.prepend(container);
}
