import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitColumns, lastPaneSpan, MIN_PANE_WIDTH } from '../src/lib/gridFit.ts';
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
