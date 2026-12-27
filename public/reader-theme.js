// Picks and applies the reading theme. The themes themselves are in /themes.

import { THEMES } from "/themes/index.js";

export const themesFor = (scheme) => THEMES.filter((theme) => theme.scheme === scheme);

/** The theme saved under `id`, or the default when it is missing or no longer ships. */
const themeOr = (id, scheme) => {
  const themes = themesFor(scheme);
  return themes.find((theme) => theme.id === id) ?? themes[0];
};

/** The light and the dark theme this device has chosen. */
export function chosenThemes(settings) {
  return { light: themeOr(settings.lightTheme, "light"), dark: themeOr(settings.darkTheme, "dark") };
}

/** What deviceSettingsForm needs to offer the themes. */
export function themeChoices(settings) {
  const chosen = chosenThemes(settings);
  return { light: { options: themesFor("light"), chosen: chosen.light }, dark: { options: themesFor("dark"), chosen: chosen.dark } };
}

/** The theme to draw now, with "Match system" resolved. */
export function readingTheme(settings) {
  const dark = settings.theme === "dark" || (settings.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  return chosenThemes(settings)[dark ? "dark" : "light"];
}

/** Dresses the reader's own bars and panels in a theme, so they and the page are one surface. */
export function applyTheme(theme) {
  const root = document.documentElement;
  root.dataset.scheme = theme.scheme;
  root.style.colorScheme = theme.scheme;
  const tokens = {
    "--bg": theme.page, "--panel": theme.page, "--sunken": theme.surface, "--ink": theme.text, "--muted": theme.muted,
    "--control": theme.muted, "--line": theme.line, "--accent": theme.link, "--signal": theme.link, "--accent-ink": theme.page,
  };
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
}
