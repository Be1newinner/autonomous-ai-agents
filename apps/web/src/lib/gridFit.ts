// How to lay N agent panes out: an automatic grid, side by side or stacked.
// Pure functions with no imports, so apps/web/test can run them with plain Node.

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

/**
 * How the developer panes are arranged:
 * - auto: the most readable grid for the window (fitColumns),
 * - columns: side by side, every pane a full-height column in one row,
 * - rows: stacked, every pane a full-width row in one column.
 */
export type Arrange = 'auto' | 'columns' | 'rows';
export const ARRANGES: readonly Arrange[] = ['auto', 'columns', 'rows'];

/** A remembered value that isn't one of the three falls back to the automatic grid. */
export function parseArrange(v: unknown): Arrange {
  return ARRANGES.includes(v as Arrange) ? (v as Arrange) : 'auto';
}

/** Narrowest a column may be dragged to (px). */
export const MIN_COL_PX = 220;
/** Shortest a stacked row may be dragged to: the pane header and a few terminal lines (px). */
export const MIN_ROW_PX = 120;
/**
 * Side by side and stacked panes scroll rather than get smaller than these (px). They sit a
 * little under the drag minimums, so a drag to the limit never adds a scrollbar.
 */
export const SCROLL_MIN_COL_PX = 200;
export const SCROLL_MIN_ROW_PX = 100;

/** Columns and rows for `n` panes. `rows` is null when the grid adds rows as needed. */
export function paneGrid(arrange: Arrange, n: number, width: number, height: number): { cols: number; rows: number | null } {
  const count = Math.max(1, n);
  if (arrange === 'columns') return { cols: count, rows: 1 };
  if (arrange === 'rows') return { cols: 1, rows: count };
  return { cols: fitColumns(n, width, height), rows: null };
}

/**
 * The length tracks sized by `weights` need so the smallest is still `min` px.
 * Side by side and stacked panes scroll past that instead of getting unreadably small.
 */
export function minTrackLength(weights: readonly number[], min: number, gap: number): number {
  if (weights.length <= 1) return 0;
  const total = weights.reduce((a, b) => a + b, 0);
  const smallest = Math.min(...weights);
  return Math.ceil((min * total) / smallest + gap * (weights.length - 1));
}

/** `count` weights from the remembered ones; missing or broken ones are 1. */
export function weightsFor(saved: readonly number[] | undefined, count: number): number[] {
  return Array.from({ length: count }, (_, i) => {
    const w = saved?.[i];
    return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : 1;
  });
}

/**
 * Where the border after track `i` sits (px from the grid's start), centered in the gap,
 * for tracks sized by `weights` across `length` px with `gap` px between them.
 */
export function borderOffset(weights: readonly number[], i: number, length: number, gap: number): number {
  const total = weights.reduce((a, b) => a + b, 0);
  const usable = length - gap * (weights.length - 1);
  const before = weights.slice(0, i + 1).reduce((a, b) => a + b, 0);
  return (usable * before) / total + gap * i + gap / 2;
}

/**
 * Dragging the border after track `i` to `pointer` px from the grid's start moves size
 * between track `i` and the next one; neither gets smaller than `min` px. Other tracks
 * keep their size. Returns null when the two tracks have no room to give.
 */
export function dragBorder(weights: readonly number[], i: number, pointer: number, length: number, gap: number, min: number): number[] | null {
  if (i < 0 || i >= weights.length - 1) return null;
  const total = weights.reduce((a, b) => a + b, 0);
  const usable = length - gap * (weights.length - 1);
  const px = weights.map((w) => (usable * w) / total);
  const pairStart = px.slice(0, i).reduce((a, b) => a + b, 0) + gap * i;
  const pair = px[i]! + px[i + 1]!;
  if (pair < min * 2) return null;
  const first = Math.min(pair - min, Math.max(min, pointer - pairStart));
  const pairWeight = weights[i]! + weights[i + 1]!;
  const next = [...weights];
  next[i] = (pairWeight * first) / pair;
  next[i + 1] = pairWeight - next[i]!;
  return next;
}
