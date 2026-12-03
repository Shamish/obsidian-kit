/** Bounded LRU storage. Costs are conservative retained-string bytes, not process RSS. */
export class ByteCache<T> {
  private entries = new Map<
    string,
    { value: T; bytes: number; expires: number }
  >();
  private bytes = 0;

  constructor(
    private maximumBytes: number,
    private maximumEntries = 32,
  ) {}

  get(key: string, now = Date.now()): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.expires <= now) {
      this.delete(key);
      return;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, bytes: number, expires = Infinity): void {
    this.delete(key);
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > this.maximumBytes)
      return;
    while (
      this.entries.size &&
      (this.bytes + bytes > this.maximumBytes ||
        this.entries.size >= this.maximumEntries)
    ) {
      this.delete(this.entries.keys().next().value!);
    }
    this.entries.set(key, { value, bytes, expires });
    this.bytes += bytes;
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }
}

/** Only ordinary text, math and Mermaid receive the short reopen cache. */
export function canReuseRender(source: string): boolean {
  if (/!\[|`\s*\$?=|<\s*(?:script|iframe|object|embed|canvas)\b/i.test(source))
    return false;
  for (const match of source.matchAll(
    /^[ \t]*(?:>[ \t]*)?(?:`{3,}|~{3,})[ \t]*([^\s`~]*)/gm,
  )) {
    if (
      match[1] &&
      !["mermaid", "math", "latex", "tex"].includes(match[1].toLowerCase())
    )
      return false;
  }
  return true;
}
