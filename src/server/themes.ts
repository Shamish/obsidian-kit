import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { ByteCache } from "../core/cache";

const compress = promisify(gzip);

/** Shared compressed bytes only; never retains another raw copy of the theme. */
export class CompressedThemes {
  private cache = new ByteCache<Buffer>(3 * 1024 * 1024, 2);
  private pending = new Map<string, Promise<Buffer>>();

  async get(
    css: string | undefined,
    revision: string,
  ): Promise<Buffer | undefined> {
    if (css === undefined) return;
    const cached = this.cache.get(revision);
    if (cached) return cached;
    const pending = this.pending.get(revision);
    if (pending) return pending;
    const result = compress(Buffer.from(css))
      .then((bytes) => {
        this.cache.set(revision, bytes, bytes.byteLength);
        return bytes;
      })
      .finally(() => this.pending.delete(revision));
    this.pending.set(revision, result);
    return result;
  }
}
