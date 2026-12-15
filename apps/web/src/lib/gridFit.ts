// How to lay N agent panes out in a grid. Pure functions with no imports, so
// apps/web/test can run them with plain Node.

/** A terminal pane narrower than this wraps Claude Code's output badly. */
export const MIN_PANE_WIDTH = 340;
/** Terminal text is wider than tall: count a pane's height as this many pixels of width. */
const READABLE_ASPECT = 1.25;

/**
 * Column count for `n` panes in a `width` x `height` area. Picks the layout whose
 * smallest pane has the most readable room, never narrower than MIN_PANE_WIDTH.
 * Four panes become 2x2 instead of three in a row and one alone below.
 */
export function fitColumns(n: number, width: number, height: number, minWidth = MIN_PANE_WIDTH): number {
  if (n <= 1 || width <= 0) return 1;
  const maxCols = Math.max(1, Math.min(n, Math.floor(width / minWidth)));
  let best = 1;
  let bestScore = -1;
  for (let cols = 1; cols <= maxCols; cols++) {
    const rows = Math.ceil(n / cols);
    const w = width / cols;
    const h = (height > 0 ? height : width / READABLE_ASPECT) / rows;
    // Usable room is limited by whichever side is short for terminal text.
    const score = Math.min(w, h * READABLE_ASPECT);
    if (score > bestScore + 0.5) {
      best = cols;
      bestScore = score;
    }
  }
  return best;
}

/**
 * How many columns the last pane should span so the last row has no hole,
 * when every pane is normal size. 3 panes in 2 columns: the third spans 2.
 */
export function lastPaneSpan(n: number, cols: number): number {
  if (n <= 0 || cols <= 1) return 1;
  const inLastRow = n % cols;
  return inLastRow === 0 ? 1 : cols - inLastRow + 1;
}
