import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_COL_PX,
  MIN_PANE_WIDTH,
  MIN_ROW_PX,
  SCROLL_MIN_COL_PX,
  SCROLL_MIN_ROW_PX,
  borderOffset,
  minTrackLength,
  dragBorder,
  fitColumns,
  lastPaneSpan,
  paneGrid,
  parseArrange,
  weightsFor,
} from '../src/lib/gridFit.ts';
import { DARK_TERMINAL, LIGHT_TERMINAL, MIN_CONTRAST, contrastRatio, terminalTheme } from '../src/lib/terminalTheme.ts';

test('one pane always fills the area', () => {
  assert.equal(fitColumns(1, 1376, 900), 1);
  assert.equal(fitColumns(0, 1376, 900), 1);
});

test('four panes on a laptop screen make a 2x2 grid, not 3 + 1', () => {
  assert.equal(fitColumns(4, 1392, 900), 2);
});

test('two panes sit side by side when there is room', () => {
  assert.equal(fitColumns(2, 1392, 900), 2);
  assert.equal(fitColumns(2, 600, 900), 1, 'too narrow for two readable panes');
});

test('many panes on a wide screen use more columns, never narrower than the minimum', () => {
  const cols = fitColumns(6, 2500, 1400);
  assert.equal(cols, 3);
  for (const [n, w, h] of [[8, 1000, 800], [5, 1700, 1000], [9, 3000, 1600]] as const) {
    const c = fitColumns(n, w, h);
    assert.ok(w / c >= MIN_PANE_WIDTH || c === 1, `${n} panes in ${w}px: ${c} columns`);
  }
});

test('the last pane spans the hole in the last row', () => {
  assert.equal(lastPaneSpan(3, 2), 2);
  assert.equal(lastPaneSpan(4, 2), 1);
  assert.equal(lastPaneSpan(5, 3), 2);
  assert.equal(lastPaneSpan(7, 3), 3);
  assert.equal(lastPaneSpan(3, 1), 1);
});

test('side by side puts every pane in one row of columns, stacked in one column of rows', () => {
  assert.deepEqual(paneGrid('columns', 4, 1392, 900), { cols: 4, rows: 1 });
  assert.deepEqual(paneGrid('rows', 4, 1392, 900), { cols: 1, rows: 4 });
  assert.deepEqual(paneGrid('auto', 4, 1392, 900), { cols: 2, rows: null }, 'auto keeps the 2x2 grid');
  assert.equal(paneGrid('columns', 0, 1392, 900).cols, 1);
});

test('side by side and stacked panes scroll before the smallest gets below the minimum', () => {
  assert.equal(minTrackLength([1, 1, 1, 1], SCROLL_MIN_COL_PX, 1), 4 * SCROLL_MIN_COL_PX + 3);
  // A column dragged to half the others' width still gets the minimum: the others get twice that.
  assert.equal(minTrackLength([2, 1, 2], SCROLL_MIN_ROW_PX, 1), 5 * SCROLL_MIN_ROW_PX + 2);
  assert.equal(minTrackLength([1], SCROLL_MIN_ROW_PX, 1), 0, 'one pane just fills the area');
});

test('dragging a border to its limit never makes the panes scroll', () => {
  assert.ok(SCROLL_MIN_COL_PX < MIN_COL_PX && SCROLL_MIN_ROW_PX < MIN_ROW_PX);
  // Four columns in 1151px, the second dragged as narrow as it goes.
  const w = dragBorder([1, 1, 1, 1], 0, 10_000, 1151, 1, MIN_COL_PX)!;
  assert.ok(minTrackLength(w, SCROLL_MIN_COL_PX, 1) <= 1151, String(w));
});

test('a saved arrangement that is not one of the three falls back to the automatic grid', () => {
  assert.equal(parseArrange('columns'), 'columns');
  assert.equal(parseArrange('rows'), 'rows');
  assert.equal(parseArrange('diagonal'), 'auto');
  assert.equal(parseArrange(undefined), 'auto');
});

test('weights fill in missing or broken values with 1 and keep only as many as there are tracks', () => {
  assert.deepEqual(weightsFor([2, 0, -1, NaN], 5), [2, 1, 1, 1, 1]);
  assert.deepEqual(weightsFor([3, 1, 2], 2), [3, 1]);
  assert.deepEqual(weightsFor(undefined, 2), [1, 1]);
});

test('a border sits between its two tracks, in the middle of the gap', () => {
  // Three equal rows over 302px with 1px gaps: rows are 100px, borders at 100.5 and 201.5.
  assert.equal(borderOffset([1, 1, 1], 0, 302, 1), 100.5);
  assert.equal(borderOffset([1, 1, 1], 1, 302, 1), 201.5);
  assert.equal(borderOffset([3, 1], 0, 401, 1), 300.5);
});

test('dragging a border moves size between its two tracks only', () => {
  // Three rows of 200px; drag the first border down to 250px.
  const next = dragBorder([1, 1, 1], 0, 250, 602, 1, MIN_ROW_PX)!;
  assert.ok(Math.abs(next[0]! - 1.25) < 1e-9 && Math.abs(next[1]! - 0.75) < 1e-9, String(next));
  assert.equal(next[2], 1, 'the third row keeps its size');
  assert.ok(Math.abs(next.reduce((a, b) => a + b, 0) - 3) < 1e-9);
});

test('a dragged track never gets smaller than the minimum', () => {
  const next = dragBorder([1, 1], 0, 5, 601, 1, MIN_ROW_PX)!;
  assert.ok(Math.abs((600 * next[0]!) / 2 - MIN_ROW_PX) < 1e-6, String(next));
  const far = dragBorder([1, 1], 0, 10_000, 601, 1, MIN_COL_PX)!;
  assert.ok(Math.abs((600 * far[1]!) / 2 - MIN_COL_PX) < 1e-6, String(far));
  assert.equal(dragBorder([1, 1], 0, 100, 300, 1, MIN_COL_PX), null, 'no room to give');
  assert.equal(dragBorder([1, 1], 1, 100, 600, 1, MIN_COL_PX), null, 'no border after the last track');
});

test('the light terminal is light and the dark one dark', () => {
  assert.equal(terminalTheme('light'), LIGHT_TERMINAL);
  assert.equal(terminalTheme('dark'), DARK_TERMINAL);
  assert.ok(contrastRatio(LIGHT_TERMINAL.background, '#ffffff') < 1.1);
  assert.ok(contrastRatio(DARK_TERMINAL.background, '#000000') < 1.2);
});

for (const [name, p] of [['light', LIGHT_TERMINAL], ['dark', DARK_TERMINAL]] as const) {
  test(`every ${name} terminal text color is readable on its background (WCAG AA)`, () => {
    const { background, cursorAccent, selectionBackground, cursor, black, ...text } = p;
    for (const [key, color] of Object.entries(text)) {
      const ratio = contrastRatio(color, background);
      assert.ok(ratio >= 4.5, `${name} ${key} ${color} on ${background}: ${ratio.toFixed(2)}`);
    }
    assert.ok(contrastRatio(p.foreground, selectionBackground) >= 4.5, `${name} selected text`);
  });
}

test('light mode makes xterm lift low-contrast colors that programs paint themselves', () => {
  assert.equal(MIN_CONTRAST.light, 4.5);
  // Claude Code's dark-theme gray, as it prints it, is too faint on white without that.
  assert.ok(contrastRatio('#999999', LIGHT_TERMINAL.background) < 4.5);
});
