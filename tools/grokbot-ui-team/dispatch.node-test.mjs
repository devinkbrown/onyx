import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isolatedRemoteConfig, buildPrompt, planDispatch } from './dispatch.mjs';
import queue from './WORK_QUEUE.json' with { type: 'json' };

test('dispatcher waits without an isolated Onyx gateway and never reads ambient auth', () => {
  const result = isolatedRemoteConfig({
    CURSOR_ACCESS_TOKEN: 'must-not-be-used',
    GROK_BOT_GATEWAY_TOKEN: 'must-not-be-used',
  });
  assert.equal(result.status, 'waiting-for-isolated-session');
  assert.ok(result.missing.includes('ONYX_GROKBOT_CREDENTIAL_FILE'));
});

test('dispatcher rejects a Legal CLI or gateway even with an acknowledgement', () => {
  const base = {
    ONYX_GROKBOT_CLI: '/home/kain/uber/.case/vendor/gbot',
    ONYX_GROKBOT_GATEWAY_URL: 'https://onyx.example.test',
    ONYX_GROKBOT_GATEWAY_TOKEN: 'opaque-test-token',
    ONYX_GROKBOT_WORKSPACE: '/home/kain/onyx',
    ONYX_GROKBOT_ISOLATION_ACK: 'SEPARATE_ONYX_GROKBOT_GATEWAY',
  };
  assert.throws(() => isolatedRemoteConfig(base), /LEGAL_BOUNDARY|GROKBOT_CLI_NOT_FOUND/);
});

test('dispatcher requires explicit isolation acknowledgement', () => {
  const base = {
    ONYX_GROKBOT_CLI: process.execPath,
    ONYX_GROKBOT_GATEWAY_URL: 'https://onyx.example.test',
    ONYX_GROKBOT_GATEWAY_TOKEN: 'opaque-test-token',
    ONYX_GROKBOT_WORKSPACE: '/home/kain/onyx',
    ONYX_GROKBOT_ISOLATION_ACK: 'no',
  };
  assert.throws(() => isolatedRemoteConfig(base), /ISOLATION_ACK_REQUIRED/);
});

test('all-phase planning excludes server work and serializes writers', () => {
  const selected = planDispatch({ phase: 'all', receipts: new Set() });
  assert.ok(selected.every((item) => item.bot !== 'serverBridge'));
  assert.equal(selected.filter((item) => item.kind === 'implementation').length, 1);
  assert.equal(selected.find((item) => item.kind === 'implementation')?.bot, 'website');
});

test('prompts carry the exact task marker and workspace boundary', () => {
  const prompt = buildPrompt(queue.items[0]);
  assert.match(prompt, new RegExp(`ONYX GROKBOT TASK ${queue.items[0].id}`));
  assert.match(prompt, /Workspace: \/home\/kain\/onyx/);
  assert.match(prompt, /Do not touch Legal/);
  assert.match(prompt, new RegExp(`END ONYX GROKBOT TASK ${queue.items[0].id}`));
});

test('server-aware research is read-only while UI prompts consume its capability map', () => {
  const serverItem = queue.items.find((item) => item.bot === 'serverFeatures');
  assert.ok(serverItem);
  const serverPrompt = buildPrompt(serverItem);
  assert.match(serverPrompt, /read-only Onyx Server capability-research task/);
  assert.match(serverPrompt, /\/home\/kain\/onyx-server source, docs, and tests/);
  assert.match(serverPrompt, /Never modify either checkout/);
  assert.match(serverPrompt, /MESSAGE_V2\/Event Spine/);

  const uiPrompt = buildPrompt(queue.items.find((item) => item.bot === 'website'));
  assert.match(uiPrompt, /UI-SERVER-FEATURES-001 capability map/);
  assert.match(uiPrompt, /server-backed, client-only, unavailable, and unknown/);
  assert.match(uiPrompt, /SESSION TOKEN\/MTOKEN\/SESSION RESUME/);
  assert.match(uiPrompt, /WS 4003 is auth-fatal/);
  assert.match(uiPrompt, /SESSION DROP\/revoke-others/);
  assert.match(uiPrompt, /onyx\/media CAP negotiation/);
  assert.doesNotMatch(uiPrompt, /read-only Onyx Server capability-research task/);
});

test('dispatcher source does not embed a credential or Legal runtime path', () => {
  const source = fs.readFileSync(new URL('./dispatch.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /GROK_BOT_GATEWAY_TOKEN\s*[:=]\s*['"][^'"]+['"]/);
  assert.doesNotMatch(source, /\/home\/kain\/uber/);
  assert.match(source, /agent-error-nonretryable/);
  assert.match(source, /remote-health-failed/);
});

test('dispatcher rejects the xAI Grok CLI credential store for Grokbot', () => {
  const base = {
    ONYX_GROKBOT_CREDENTIAL_FILE: '/home/kain/.grok/auth.json',
    ONYX_GROKBOT_WORKSPACE: '/home/kain/onyx',
    ONYX_GROKBOT_ISOLATION_ACK: 'SEPARATE_ONYX_GROKBOT_GATEWAY',
  };
  assert.throws(() => isolatedRemoteConfig(base), /GROKBOT_CREDENTIAL_SOURCE/);
});
