// SPDX-License-Identifier: AGPL-3.0-or-later
/* Socket bridge smoke: the private runtime owns the IRC socket. `wsSend`
   lines reach `runtime.sendLine` with exactly one trailing CRLF stripped and
   any embedded delimiter rejected; without the runtime nothing connects
   (the retired direct-WebSocket fallback is gone). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
createRequire(import.meta.url)('./ports.js');

const PORT_NAMES = ['wsConnect', 'wsSend', 'wsClose', 'vaultPut', 'vaultGet', 'passkeyCreate', 'passkeyGet', 'passkeySettleRequest', 'dmSealRequest', 'dmOpenRequest', 'dmPublishKey', 'roomSealRequest', 'roomOpenRequest', 'groupControlInstall', 'groupDirectoryDerive'];

function harness() {
  const handlers = {};
  const closed = [];
  const ports = {};
  for (const name of PORT_NAMES) {
    ports[name] = { subscribe: callback => { handlers[name] = callback; } };
  }
  ports.wsOpened = { send: () => {} };
  ports.wsClosed = { send: value => closed.push(value) };
  ports.wsLines = { send: () => {} };
  return { handlers, closed, ports };
}

test('runtime transport receives one unframed line per send and rejects injection', () => {
  assert.equal(globalThis.OnyxPorts.normalizeRuntimeLine('CAP LS 302\r\n'), 'CAP LS 302');
  assert.equal(globalThis.OnyxPorts.normalizeRuntimeLine('NICK guest'), 'NICK guest');
  assert.equal(globalThis.OnyxPorts.normalizeRuntimeLine('CAP LS\r\nUSER injected'), null);
  assert.equal(globalThis.OnyxPorts.normalizeRuntimeLine('bad\x00line\r\n'), null);
  assert.equal(globalThis.OnyxPorts.normalizeRuntimeLine(''), null);

  const { handlers, ports } = harness();
  const sent = [];
  const connects = [];
  let closes = 0;
  const runtime = {
    connect(url) { connects.push(url); },
    sendLine(line) { sent.push(line); },
    close() { closes += 1; },
    isOpen() { return true; },
    isPrivateRuntimeActive() { return true; },
    ownerSnapshot() { return null; },
  };
  globalThis.OnyxPorts.wire({ ports }, { runtime });
  handlers.wsConnect({ url: 'wss://example.test/ws' });
  assert.deepEqual(connects, ['wss://example.test/ws']);
  handlers.wsSend('CAP LS 302\r\n');
  handlers.wsSend('NICK guest');
  handlers.wsSend('PRIVMSG #room :bad\r\nOPER injected');
  handlers.wsSend('bad\x00line');
  handlers.wsSend('');
  handlers.wsSend('PING :probe\r\n');
  assert.deepEqual(sent, ['CAP LS 302', 'NICK guest', 'PING :probe']);
  handlers.wsClose();
  assert.equal(closes, 1);
});

test('without the private runtime no endpoint is ever opened', () => {
  const previous = globalThis.WebSocket;
  const created = [];
  globalThis.WebSocket = class { constructor(url) { created.push(url); } addEventListener() {} };
  const { handlers, closed, ports } = harness();
  try {
    globalThis.OnyxPorts.wire({ ports });
    for (const url of ['wss://example.test/ws', 'ws://example.test/ws', 'wss://user:pw@example.test/ws', 'javascript:alert(1)']) {
      handlers.wsConnect({ url });
    }
    assert.deepEqual(created, []);
    assert.equal(closed.length, 4);
    assert.ok(closed.every(value => value.clean === false));
  } finally {
    globalThis.WebSocket = previous;
  }
});
