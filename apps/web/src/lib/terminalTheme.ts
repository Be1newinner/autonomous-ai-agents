// xterm.js color themes for the agent terminals, one per app theme.
// Pure data with no imports, so the contrast test (apps/web/test) can load it with plain Node.

export interface TerminalPalette {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export const DARK_TERMINAL: TerminalPalette = {
  background: '#0b0d12',
  foreground: '#e6e8ee',
  cursor: '#c4b5fd',
  cursorAccent: '#0b0d12',
  selectionBackground: '#3b3f5c',
  black: '#1b1e28',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#e6e8ee',
  brightBlack: '#7c8494',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#ffffff',
};

/**
 * Light theme. "White" and "black" swap roles: programs written for dark
 * terminals print white text, which must still show on a white background.
 */
export const LIGHT_TERMINAL: TerminalPalette = {
  background: '#ffffff',
  foreground: '#1f2430',
  cursor: '#6d28d9',
  cursorAccent: '#ffffff',
  selectionBackground: '#c7d2fe',
  black: '#1f2430',
  red: '#b91c1c',
  green: '#15803d',
  yellow: '#8a5a00',
  blue: '#1d4ed8',
  magenta: '#7e22ce',
  cyan: '#0e7490',
  white: '#4b5563',
  brightBlack: '#5b6270',
  brightRed: '#991b1b',
  brightGreen: '#166534',
  brightYellow: '#7c4a03',
  brightBlue: '#1e40af',
  brightMagenta: '#6b21a8',
  brightCyan: '#155e75',
  brightWhite: '#111827',
};

/**
 * xterm raises the contrast of any text below this ratio against its background.
 * Claude Code paints with its own RGB colors (made for dark terminals unless you
 * pick its light theme), so the palette alone can't keep a light terminal readable.
 */
export const MIN_CONTRAST = { dark: 1, light: 4.5 } as const;

export function terminalTheme(theme: 'dark' | 'light'): TerminalPalette {
  return theme === 'light' ? LIGHT_TERMINAL : DARK_TERMINAL;
}

/** WCAG contrast ratio between two #rrggbb colors (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
