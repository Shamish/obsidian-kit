export const PLUGIN_ID = "obsidian-kit-companion";
export const VERSION = "0.3.1";
export const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
export const MAX_ASSET_BYTES = 8 * 1024 * 1024;
export const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
export const MAX_RENDER_WIDTH = 8192;

export interface Connection {
  version: 1;
  port: number;
  token: string;
  vaultPath: string;
  vaultName: string;
  pid: number;
}

export interface ActiveNoteInfo {
  path: string | null;
  basename?: string;
}

export interface PreviewSnapshot {
  name: string;
  revision: string;
  html: string;
  css?: string;
  styleRevision: string;
  bodyClasses: string;
  bodyStyle: string;
  htmlStyle: string;
  viewClasses: string;
  engineVersion: string;
  theme: string;
  warnings: string[];
  renderedAt: number;
  durationMs: number;
  layoutWidth: number;
  requiresLayout: boolean;
  cacheHit?: boolean;
  timings?: {
    nativeMs: number;
    sourceMs?: number;
    markdownMs?: number;
    shared?: boolean;
    settleMs: number;
    exportMs: number;
    stylesMs: number;
  };
  links: Record<
    string,
    { target: string; label: string; external: boolean; fragment?: string }
  >;
}

export class PreviewError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
