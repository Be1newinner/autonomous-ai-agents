import { test } from 'node:test';
import assert from 'node:assert/strict';

const { modeOptIn } = await import('../src/agentFiles.ts');

test("an agent's chosen mode pre-accepts Claude Code's opt-in dialog for it", () => {
  assert.deepEqual(modeOptIn('auto'), { skipAutoPermissionPrompt: true });
  assert.deepEqual(modeOptIn('bypassPermissions'), { skipDangerousModePermissionPrompt: true });
  assert.deepEqual(modeOptIn('manual'), {});
  assert.deepEqual(modeOptIn('acceptEdits'), {});
});
