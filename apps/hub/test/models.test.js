import { test } from 'node:test';
import assert from 'node:assert/strict';

const { mainModel, subagentModel } = await import('../src/models.ts');

test('explicit agent model beats the project default, which beats the built-in default', () => {
  const s = { defaultModel: 'opus', defaultSubagentModel: 'sonnet' };
  assert.equal(mainModel({ model: 'haiku' }, s), 'haiku');
  assert.equal(mainModel({ model: null }, s), 'opus');
  assert.equal(mainModel({ model: null }, { defaultModel: null, defaultSubagentModel: null }), 'sonnet');
});

test('subagents default to the cheap model', () => {
  const none = { defaultModel: null, defaultSubagentModel: null };
  assert.equal(subagentModel({ subagentModel: null }, none), 'haiku');
  assert.equal(subagentModel({ subagentModel: 'opus' }, none), 'opus');
  assert.equal(subagentModel({ subagentModel: null }, { ...none, defaultSubagentModel: 'sonnet' }), 'sonnet');
});
