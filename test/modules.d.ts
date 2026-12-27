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
