import { tr } from "../core/i18n";
/** Make native image nodes and CSS backgrounds portable, sharing one bounded payload budget. */
export async function inlineMedia(
  root: HTMLElement,
  resolve: (url: string) => Promise<string | undefined>,
  maximumBytes: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const warnings: string[] = [];
  const cache = new Map<string, string | undefined>();
  let bytes = 0;
  const embed = async (url: string) => {
    signal?.throwIfAborted();
    if (!cache.has(url)) {
      try {
        cache.set(url, await resolve(url));
      } catch {
        signal?.throwIfAborted();
        cache.set(url, undefined);
      }
    }
    const value = cache.get(url);
    if (!value || bytes + value.length > maximumBytes) return;
    bytes += value.length;
    return value;
  };
  for (const image of root.querySelectorAll<HTMLImageElement>("img")) {
    const src = image.getAttribute("src");
    if (src) {
      const value = await embed(src);
      if (value) image.src = value;
      else {
        image.removeAttribute("src");
        warnings.push(tr("Image available only in Obsidian: {0}", image.alt || tr("attachment")));
      }
    }
    image.removeAttribute("srcset");
    image.loading = "eager";
  }
  for (const element of root.querySelectorAll<HTMLElement>("[style]")) {
    const style = element.getAttribute("style") || "";
    const urls = [...style.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)];
    const parts: string[] = [];
    let cursor = 0;
    for (const match of urls) {
      const [expression, , url] = match;
      parts.push(style.slice(cursor, match.index));
      cursor = match.index! + expression.length;
      if (url.startsWith("#")) {
        parts.push(expression);
        continue;
      }
      const value = await embed(url);
      parts.push(`url("${value || "data:,"}")`);
      if (!value)
        warnings.push(tr("Could not embed the background image. Open the note in Obsidian."));
    }
    if (urls.length) {
      parts.push(style.slice(cursor));
      element.setAttribute("style", parts.join(""));
    }
  }
  return warnings;
}
