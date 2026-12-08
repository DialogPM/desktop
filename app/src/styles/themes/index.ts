// Registry of the extra visual styles (Settings → Appearance). Each style is one CSS file in
// this folder, selected by data-style="<id>" on <html> (lib/appearance.ts), plus one entry in
// STYLES below. The files are loaded by the glob at the bottom, so removing a style is:
// delete its <id>.css and delete its line here. A stored choice whose id is gone falls back
// to the built-in direction.
//
// The styles come from the Claude Design boards "ChatApp · 30 stiluri" (three sets). `base`
// is the built-in direction whose layout the style keeps (A flush panes, B floating panels);
// `preview` holds the colors of the swatch in the picker (chat background, incoming bubble,
// outgoing bubble, accent).

export type StyleSet = "original" | "pro" | "modern";

export interface StylePreview {
  bg: string;
  in: string;
  out: string;
  accent: string;
}

export interface StyleDef {
  id: string;
  /** Name of the board; a proper name, not translated. */
  name: string;
  set: StyleSet;
  base: "A" | "B";
  preview: { light: StylePreview; dark: StylePreview };
}

/** Sets in the order shown in the picker. */
export const STYLE_SETS: StyleSet[] = ["original", "pro", "modern"];

// prettier-ignore
export const STYLES: StyleDef[] = [
  { id: "noapte-neon", name: "Noapte neon", set: "original", base: "A", preview: { light: { bg: "#f1f9f7", in: "#ffffff", out: "linear-gradient(135deg,#0F766E 0%,#2563EB 100%)", accent: "#00806f" }, dark: { bg: "#0b1124", in: "#18213f", out: "linear-gradient(135deg,#0F766E 0%,#2563EB 100%)", accent: "#2dd4bf" } } },
  { id: "monocrom", name: "Monocrom", set: "original", base: "A", preview: { light: { bg: "#fafafa", in: "#ffffff", out: "#0a0a0a", accent: "#0a0a0a" }, dark: { bg: "#050505", in: "#171717", out: "#333333", accent: "#fafafa" } } },
  { id: "pastel", name: "Pastel", set: "original", base: "A", preview: { light: { bg: "#fcfaff", in: "#ffffff", out: "#ffe3d3", accent: "#7c5cdb" }, dark: { bg: "#0e0d13", in: "#201f28", out: "#5a3a2c", accent: "#a78eff" } } },
  { id: "editorial", name: "Editorial", set: "original", base: "A", preview: { light: { bg: "#f6f1e8", in: "#ffffff", out: "#eadcc4", accent: "#a8432a" }, dark: { bg: "#130d0b", in: "#281e1b", out: "#53261b", accent: "#ee8267" } } },
  { id: "dev-dark", name: "Dev Dark", set: "original", base: "A", preview: { light: { bg: "#f4f8f4", in: "#ffffff", out: "#cbeccc", accent: "#008516" }, dark: { bg: "#010409", in: "#161b22", out: "#1a3326", accent: "#3fb950" } } },
  { id: "neo-brutal", name: "Neo-brutal", set: "original", base: "A", preview: { light: { bg: "#fffbef", in: "#ffffff", out: "#b8f28a", accent: "#ff5c35" }, dark: { bg: "#181818", in: "#262626", out: "#b8f28a", accent: "#ff6a45" } } },
  { id: "nordic", name: "Nordic", set: "original", base: "A", preview: { light: { bg: "#f5f8fb", in: "#ffffff", out: "#d7e5fb", accent: "#2f6fde" }, dark: { bg: "#0b0e14", in: "#1c2128", out: "#203559", accent: "#64a2ff" } } },
  { id: "espresso", name: "Espresso", set: "original", base: "A", preview: { light: { bg: "#faf6f1", in: "#ffffff", out: "#f8dcba", accent: "#a56400" }, dark: { bg: "#15100d", in: "#2a211b", out: "#4a3417", accent: "#e8a33d" } } },
  { id: "contrast-ridicat", name: "Contrast ridicat", set: "original", base: "A", preview: { light: { bg: "#ffffff", in: "#f2f2f2", out: "#ffe500", accent: "#0033cc" }, dark: { bg: "#000000", in: "#141414", out: "#ffe500", accent: "#ffe500" } } },
  { id: "sunset", name: "Sunset", set: "original", base: "A", preview: { light: { bg: "#fff9f6", in: "#ffffff", out: "linear-gradient(135deg,#B93C12 0%,#C2255C 100%)", accent: "#c8372d" }, dark: { bg: "#130c0b", in: "#281e1c", out: "linear-gradient(135deg,#B93C12 0%,#C2255C 100%)", accent: "#fd7465" } } },
  { id: "slate", name: "Slate", set: "pro", base: "A", preview: { light: { bg: "#f5f6f9", in: "#ffffff", out: "#4f46e5", accent: "#4f46e5" }, dark: { bg: "#0d0e14", in: "#1e2028", out: "#8b97ff", accent: "#8b97ff" } } },
  { id: "graphite", name: "Graphite", set: "pro", base: "A", preview: { light: { bg: "#f6f6fc", in: "#ffffff", out: "#695dde", accent: "#695dde" }, dark: { bg: "#0f1014", in: "#1c1d24", out: "#6a5ae8", accent: "#6a5ae8" } } },
  { id: "emerald", name: "Emerald", set: "pro", base: "A", preview: { light: { bg: "#f3efe7", in: "#ffffff", out: "#d8ebdf", accent: "#0f7a5e" }, dark: { bg: "#09100d", in: "#19231f", out: "#00412f", accent: "#5eb99a" } } },
  { id: "ocean", name: "Ocean", set: "pro", base: "A", preview: { light: { bg: "#f6f9fc", in: "#ffffff", out: "linear-gradient(135deg,#1F63D6 0%,#0B7C9A 100%)", accent: "#1f6feb" }, dark: { bg: "#0b0e14", in: "#1c2128", out: "linear-gradient(135deg,#1F63D6 0%,#0B7C9A 100%)", accent: "#61a3ff" } } },
  { id: "sand-sage", name: "Sand & Sage", set: "pro", base: "A", preview: { light: { bg: "#f5f0e7", in: "#ffffff", out: "#e1e8d9", accent: "#5e7a5a" }, dark: { bg: "#0b100b", in: "#1c221b", out: "#233d20", accent: "#91ae8c" } } },
  { id: "midnight-teal", name: "Midnight Teal", set: "pro", base: "A", preview: { light: { bg: "#f2f9f6", in: "#ffffff", out: "#beeedb", accent: "#00825a" }, dark: { bg: "#0b1617", in: "#15262a", out: "#14453a", accent: "#34d3a6" } } },
  { id: "arctic", name: "Arctic", set: "pro", base: "A", preview: { light: { bg: "#ffffff", in: "#f1f4f7", out: "#0a7aa2", accent: "#0a7aa2" }, dark: { bg: "#090f13", in: "#192227", out: "#54b1db", accent: "#54b1db" } } },
  { id: "charcoal-amber", name: "Charcoal & Amber", set: "pro", base: "A", preview: { light: { bg: "#faf6f1", in: "#ffffff", out: "#f9dcba", accent: "#a86100" }, dark: { bg: "#131316", in: "#1f1f23", out: "#3a2c14", accent: "#f0a43a" } } },
  { id: "lavender", name: "Lavender", set: "pro", base: "A", preview: { light: { bg: "#faf9fe", in: "#ffffff", out: "linear-gradient(135deg,#6D4FD8 0%,#4F46E5 100%)", accent: "#6d4fd8" }, dark: { bg: "#0e0e13", in: "#201f28", out: "linear-gradient(135deg,#6D4FD8 0%,#4F46E5 100%)", accent: "#a190ff" } } },
  { id: "liquid-glass", name: "Liquid Glass", set: "modern", base: "A", preview: { light: { bg: "#f4f6fb", in: "#fefeff", out: "#0a6cff", accent: "#0a6cff" }, dark: { bg: "#0a0a10", in: "#222228", out: "#60a5fa", accent: "#60a5fa" } } },
  { id: "liquid-glass-dark", name: "Liquid Glass Dark", set: "modern", base: "A", preview: { light: { bg: "#f8f6fc", in: "#fefeff", out: "#5b3fe0", accent: "#5b3fe0" }, dark: { bg: "#0a0a10", in: "#222228", out: "#6a4ef2", accent: "#6a4ef2" } } },
  { id: "cloud-dancer", name: "Cloud Dancer", set: "modern", base: "A", preview: { light: { bg: "#f8f7f3", in: "#ffffff", out: "#14503f", accent: "#14503f" }, dark: { bg: "#09100d", in: "#19231f", out: "#79b39e", accent: "#79b39e" } } },
  { id: "phthalo", name: "Phthalo", set: "modern", base: "A", preview: { light: { bg: "#f2f9f6", in: "#ffffff", out: "#00845a", accent: "#00845a" }, dark: { bg: "#081713", in: "#11261f", out: "#00b386", accent: "#00b386" } } },
  { id: "electric-lime", name: "Electric Lime", set: "modern", base: "A", preview: { light: { bg: "#f6f8f2", in: "#ffffff", out: "#c6f432", accent: "#5b7d00" }, dark: { bg: "#101010", in: "#1d1d1d", out: "#c6f432", accent: "#c6f432" } } },
  { id: "electric-blue", name: "Electric Blue", set: "modern", base: "A", preview: { light: { bg: "#f7f8fc", in: "#ffffff", out: "#2e3bff", accent: "#2e3bff" }, dark: { bg: "#0c0e14", in: "#1d2028", out: "#789dff", accent: "#789dff" } } },
  { id: "tangerine", name: "Tangerine", set: "modern", base: "A", preview: { light: { bg: "#fffaf6", in: "#ffffff", out: "linear-gradient(135deg,#C2410C 0%,#A3360A 100%)", accent: "#c9440d" }, dark: { bg: "#130d0b", in: "#271e1b", out: "linear-gradient(135deg,#C2410C 0%,#A3360A 100%)", accent: "#fb794e" } } },
  { id: "aurora", name: "Aurora", set: "modern", base: "A", preview: { light: { bg: "#fbfbfd", in: "#ffffff", out: "linear-gradient(135deg,#0369A1 0%,#6D28D9 100%)", accent: "#0369a1" }, dark: { bg: "#080a11", in: "#191b22", out: "linear-gradient(135deg,#0369A1 0%,#6D28D9 100%)", accent: "#38bdf8" } } },
  { id: "soft-earth", name: "Soft Earth", set: "modern", base: "A", preview: { light: { bg: "#fbf8f4", in: "#ffffff", out: "#ddede5", accent: "#2f7d66" }, dark: { bg: "#09100e", in: "#19231f", out: "#004130", accent: "#6ab69d" } } },
  { id: "ultraviolet-ai", name: "Ultraviolet AI", set: "modern", base: "A", preview: { light: { bg: "#f6f6fc", in: "#ffffff", out: "#7856d8", accent: "#7856d8" }, dark: { bg: "#0e0d13", in: "#1b1925", out: "#7a4bea", accent: "#7a4bea" } } },
];

export function findStyle(id: string | null | undefined): StyleDef | undefined {
  return id ? STYLES.find((s) => s.id === id) : undefined;
}

// Loads every style sheet of this folder (side effect only).
import.meta.glob("./*.css", { eager: true });
