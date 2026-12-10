/** Parse a #rrggbb hex string into RGB components (returns null when invalid). */
export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const toHex = ({ r, g, b }: { r: number; g: number; b: number }) =>
  '#' + [r, g, b].map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('');

/** Temporary background used while a word is being selected (not a saved-word highlight). */
export const SELECTION_BG_COLOR = '#fef08a';

/** Page backgrounds per theme (mirrors --bg-main in index.css). */
const THEME_BACKGROUND: Record<string, string> = {
  light: '#ffffff',
  sepia: '#f7f3e8',
  dark: '#121417',
};

/** The reading surface color for a theme. */
export function themeBackground(theme: string): string {
  return THEME_BACKGROUND[theme] ?? THEME_BACKGROUND.sepia;
}

function relativeLuminance({ r, g, b }: { r: number; g: number; b: number }): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The user's saved-word text color, adjusted so it stays readable on the page
 * background of the given theme: darkened for light themes, lightened for dark
 * themes, until the contrast target is reached. Hue is preserved and a color
 * that is already readable is returned unchanged.
 *
 * The default is yellow (#fef08a): on light themes it renders as gold, on dark
 * themes it stays bright yellow — the reader's original look for saved words.
 */
export function legibleTextColor(hex: string, theme: string, minContrast = 3): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return theme === 'dark' ? '#fde047' : '#ca8a04';

  const surface = hexToRgb(themeBackground(theme))!;
  if (contrastRatio(rgb, surface) >= minContrast) return toHex(rgb);

  const target = relativeLuminance(surface) > 0.4 ? 0 : 255; // darken on light, lighten on dark
  for (let step = 0.02; step <= 1.0001; step += 0.02) {
    const t = Math.min(1, step);
    const candidate = {
      r: Math.round(rgb.r + (target - rgb.r) * t),
      g: Math.round(rgb.g + (target - rgb.g) * t),
      b: Math.round(rgb.b + (target - rgb.b) * t),
    };
    if (contrastRatio(candidate, surface) >= minContrast) return toHex(candidate);
  }
  return target === 0 ? '#000000' : '#ffffff';
}
