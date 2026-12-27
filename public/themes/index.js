// The color themes for reading books. Each is one file of plain data here.
//
// To add one, copy a file, change its values and add it to the list below:
//   id       the file's name, without .js. It's what a browser remembers, so
//            don't rename a theme once it has shipped.
//   name     what the menu says
//   scheme   "light" or "dark": which of the two menus it's in
//   page     the page, and the bars around it
//   surface  text fields in the reader's panels
//   text     body text
//   muted    secondary text, and the borders of buttons and fields
//   link     links, the current choice and the focus ring
//   line     hairlines (decorative)
// Colors are six-digit hex. `npm test` checks the list, the format and the
// contrast: text needs 7:1 on page and surface, muted and link 4.5:1.

import cygnusLight from "./cygnus-light.js";
import cygnusDark from "./cygnus-dark.js";
import classicLight from "./classic-light.js";
import classicDark from "./classic-dark.js";

/** In menu order. The first light and the first dark theme are the defaults. */
export const THEMES = [cygnusLight, cygnusDark, classicLight, classicDark];
