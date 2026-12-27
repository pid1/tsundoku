/// <reference types="@cloudflare/vitest-plugin/types" />

/** Vite's `?raw` import: the file's text. */
declare module "*?raw" {
  const text: string;
  export default text;
}

/** Vite's glob import, for reading every migration in order. */
interface ImportMeta {
  glob(pattern: string, options: { query: "?raw"; import: "default"; eager: true }): Record<string, string>;
}

/** The reading themes, which are plain JavaScript because the browser loads them as they are. */
declare module "*/public/themes/index.js" {
  type Color = "page" | "surface" | "text" | "muted" | "link" | "line";
  export const THEMES: ({ id: string; name: string; scheme: "light" | "dark" } & Record<Color, string>)[];
}
