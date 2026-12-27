import { describe, expect, it } from "vitest";
import { THEMES } from "../../public/themes/index.js";

const files = import.meta.glob("../../public/themes/*.js", { query: "?raw", import: "default", eager: true });
const COLORS = ["page", "surface", "text", "muted", "link", "line"] as const;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("reading themes", () => {
  it("lists every theme file once, under its own name", () => {
    const names = Object.keys(files).map((path) => path.split("/").pop()!.replace(/\.js$/, "")).filter((name) => name !== "index");
    expect(THEMES.map((t) => t.id).sort()).toEqual(names.sort());
    expect(new Set(THEMES.map((t) => t.name)).size).toBe(THEMES.length);
  });

  it("defaults to the Cygnus pair", () => {
    expect(THEMES.find((t) => t.scheme === "light")!.id).toBe("cygnus-light");
    expect(THEMES.find((t) => t.scheme === "dark")!.id).toBe("cygnus-dark");
  });

  it.each(THEMES.map((t) => [t.id, t] as const))("%s is complete and readable", (_id, theme) => {
    expect(theme.name).toBeTruthy();
    expect(["light", "dark"]).toContain(theme.scheme);
    // These values go straight into CSS, so nothing but a color may get through.
    for (const key of COLORS) expect(theme[key], key).toMatch(/^#[0-9a-f]{6}$/i);
    expect(luminance(theme.page) > luminance(theme.text)).toBe(theme.scheme === "light");
    for (const ground of [theme.page, theme.surface]) {
      expect(contrast(theme.text, ground), "text").toBeGreaterThanOrEqual(7);
      expect(contrast(theme.muted, ground), "muted").toBeGreaterThanOrEqual(4.5);
      expect(contrast(theme.link, ground), "link").toBeGreaterThanOrEqual(4.5);
    }
  });
});
