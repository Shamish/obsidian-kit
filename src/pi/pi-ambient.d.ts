declare module "typebox" {
  export interface TSchema {
    [key: string]: unknown;
  }
  export type Static<T> = unknown;
  export const Type: {
    Object<T extends Record<string, TSchema>>(props: T, opts?: Record<string, unknown>): TSchema;
    String(opts?: Record<string, unknown>): TSchema;
    Number(opts?: Record<string, unknown>): TSchema;
    Integer(opts?: Record<string, unknown>): TSchema;
    Boolean(opts?: Record<string, unknown>): TSchema;
    Array(items: TSchema, opts?: Record<string, unknown>): TSchema;
    Optional<T extends TSchema>(schema: T): T;
    Record(key: TSchema, value: TSchema, opts?: Record<string, unknown>): TSchema;
    Unknown(opts?: Record<string, unknown>): TSchema;
    Union(schemas: TSchema[], opts?: Record<string, unknown>): TSchema;
  };
}

declare module "@earendil-works/pi-ai" {
  import type { TSchema } from "typebox";
  export function StringEnum<T extends readonly string[]>(
    values: T,
    opts?: Record<string, unknown>,
  ): TSchema;
}

declare module "@earendil-works/pi-tui" {
  export interface TuiMouseEvent {
    type: "press" | "release" | "move" | "drag" | "click" | "wheel";
    wheelDelta?: number;
  }

  export interface TuiMouseEventResult {
    handled?: boolean;
  }

  export interface Component {
    render(width: number): readonly string[];
    invalidate(): void;
    handleInput?(data: string): void;
    handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;
    capturesViewportInput?: boolean;
  }

  export class Text implements Component {
    constructor(text?: string, paddingX?: number, paddingY?: number);
    setText(text: string): void;
    render(width: number): string[];
    invalidate(): void;
  }

  export class Container implements Component {
    addChild(child: Component): void;
    render(width: number): readonly string[];
    invalidate(): void;
  }

  export interface MarkdownTheme {
    heading: (text: string) => string;
    link: (text: string) => string;
    linkUrl: (text: string) => string;
    code: (text: string) => string;
    codeBlock: (text: string) => string;
    codeBlockBorder: (text: string) => string;
    quote: (text: string) => string;
    quoteBorder: (text: string) => string;
    hr: (text: string) => string;
    listBullet: (text: string) => string;
    bold: (text: string) => string;
    italic: (text: string) => string;
    strikethrough: (text: string) => string;
    underline: (text: string) => string;
  }

  export class Markdown {
    constructor(text: string, paddingX: number, paddingY: number, theme: MarkdownTheme);
    setText(text: string): void;
    render(width: number): readonly string[];
    invalidate(): void;
  }

  export const Key: {
    escape: string;
    enter: string;
    tab: string;
    backspace: string;
    up: string;
    down: string;
    left: string;
    right: string;
    pageUp: string;
    pageDown: string;
    home: string;
    end: string;
  };

  export interface AutocompleteItem {
    value: string;
    label: string;
    description?: string;
  }

  export interface AutocompleteSuggestions {
    items: AutocompleteItem[];
    prefix: string;
  }

  export interface AutocompleteProvider {
    triggerCharacters?: string[];
    getSuggestions(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
      options: { signal: AbortSignal; force?: boolean },
    ): Promise<AutocompleteSuggestions | null>;
    applyCompletion(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
      item: AutocompleteItem,
      prefix: string,
    ): {
      lines: string[];
      cursorLine: number;
      cursorCol: number;
    };
    shouldTriggerFileCompletion?(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
    ): boolean;
  }

  export function matchesKey(data: string, key: string): boolean;
  export function truncateToWidth(text: string, width: number, ellipsis?: string): string;
  export function visibleWidth(text: string): number;
}

declare module "@earendil-works/pi-coding-agent" {
  import type { AutocompleteItem, AutocompleteProvider, Component, MarkdownTheme } from "@earendil-works/pi-tui";
  import type { TSchema } from "typebox";

  export interface Theme {
    fg(role: string, text: string): string;
    bold(text: string): string;
  }

  export function getMarkdownTheme(): MarkdownTheme;

  export interface ToolAnnotations {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  }

  export interface ToolNamespace {
    name: string;
    aliases?: string[];
    description?: string;
    instructions?: string;
  }

  export type ToolExposure = "direct" | "model-only" | "codemode" | "deferred" | "hidden";

  export interface ToolResult<D = unknown> {
    content: Array<{ type: "text"; text: string }>;
    details: D;
    structuredContent?: unknown;
    isError?: boolean;
  }

  export interface ToolRenderContext<A = Record<string, unknown>> {
    lastComponent?: Component;
    args?: A;
    isError?: boolean;
    expanded?: boolean;
    isPartial?: boolean;
    keyHint(keybinding: string, description: string): string;
    keyText(keybinding: string): string;
    invalidate(): void;
  }

  export interface ToolDefinition<P = Record<string, unknown>, D = unknown> {
    name: string;
    label: string;
    description: string;
    promptSnippet?: string;
    promptGuidelines?: string[];
    parameters: TSchema;
    outputSchema?: TSchema;
    exposure?: ToolExposure;
    namespace?: ToolNamespace;
    defaultActive?: boolean;
    annotations?: ToolAnnotations;
    execute(
      toolCallId: string,
      params: P,
      signal: AbortSignal | undefined,
      onUpdate: ((partial: ToolResult<D>) => void) | undefined,
      ctx: ExtensionContext,
    ): Promise<ToolResult<D>>;
    renderCall?(args: P, theme: Theme, context: ToolRenderContext<P>): Component;
    renderResult?(
      result: ToolResult<D>,
      options: { expanded: boolean; isPartial: boolean },
      theme: Theme,
      context: ToolRenderContext<P>,
    ): Component;
  }

  export interface ExtensionContext {
    cwd: string;
    hasUI: boolean;
    mode?: string;
    ui: {
      theme: Theme;
      select(title: string, options: string[]): Promise<string | undefined>;
      confirm(title: string, message: string, opts?: Record<string, unknown>): Promise<boolean>;
      notify(message: string, level?: "info" | "warning" | "error"): void;
      pasteToEditor(text: string): void;
      addAutocompleteProvider?(
        factory: (current: AutocompleteProvider) => AutocompleteProvider,
      ): void;
      custom<T>(
        factory: (
          tui: { terminal: { rows: number; columns?: number }; requestRender(): void },
          theme: Theme,
          keybindings: unknown,
          done: (result?: T) => void,
        ) => Component & { dispose?(): void },
      ): Promise<T>;
    };
  }

  export interface ExtensionAPI {
    on(event: string, handler: (event: any, ctx: ExtensionContext) => unknown): void;
    registerTool<P = Record<string, unknown>, D = unknown>(def: ToolDefinition<P, D>): void;
    registerEntryRenderer<T>(
      customType: string,
      renderer: (entry: { data?: T }, options: unknown, theme: Theme) => Component | undefined,
    ): void;
    appendEntry<T>(customType: string, data: T): void;
    registerCommand(
      name: string,
      spec: {
        description: string;
        getArgumentCompletions?: (
          argumentPrefix: string,
        ) => AutocompleteItem[] | null | Promise<AutocompleteItem[] | null>;
        handler(args: string | undefined, ctx: ExtensionContext): Promise<void> | void;
      },
    ): void;
    getActiveTools(): string[];
    setActiveTools(names: string[]): void;
  }

  export function withFileMutationQueue<T>(
    absPath: string,
    fn: () => Promise<T>,
  ): Promise<T>;
}
