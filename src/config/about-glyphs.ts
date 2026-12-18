// [LAW:one-source-of-truth] The glyphs the About menu draws. The menu renders
// them and the browser tests click them; this leaf imports nothing, so a
// browser bundle can name a glyph without pulling in the config graph.
// Nerd Font icons: nf-cod-debug_continue_small for About, nf-oct-bug for
// Debug. A font without them shows each private-use cell as a blank box.
export const ABOUT_GLYPH = "\u{EBE0}";
export const DEBUG_GLYPH = "\u{F46F}";
