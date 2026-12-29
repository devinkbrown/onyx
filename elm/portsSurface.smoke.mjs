/* Ports surface smoke test — the retired standalone (runtime-less) vault,
   outbox, direct socket, binary media, web push and DM/room/group crypto
   implementations are gone from the page global, and the crypto-adjacent
   ports answer fail-closed so nothing seals, installs or publishes outside
   the private runtime.
   Run with:
     node --test elm/portsSurface.smoke.mjs
   (from the repo root). Zero dependencies beyond node itself. */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("./ports.js");
const { OnyxPorts } = globalThis;

test("no second vault, outbox, socket or crypto implementation is published", () => {
  for (const name of [
    "vaultStore", "outboxStore", "sasl", "createE2ee", "wireE2ee", "createRoomCrypto", "wireRoom",
    "createGroupControlVerify", "wireGroupControl", "createGroupDirectory", "wireGroupDirectory",
    "createGroupPublisherIdentity", "wireGroupPublisher", "createWebPush", "wireWebPush",
    "createMediaBinary", "wireMediaBinary", "mediaReceiveRaw", "createGroupWelcome", "wireGroupWelcome",
  ]) {
    assert.equal(OnyxPorts[name], undefined, `${name} must not be exported`);
  }
  assert.equal(typeof OnyxPorts.wire, "function");
  assert.equal(typeof OnyxPorts.createAttributionIdentity, "function");
});

const SUBSCRIBED = [
  "runtimePrivateReport", "wsConnect", "wsSend", "wsClose", "vaultPut", "vaultGet", "passkeyCreate", "passkeyGet", "passkeySettleRequest",
  "dmSealRequest", "dmOpenRequest", "dmPublishKey", "roomSealRequest", "roomOpenRequest", "groupControlInstall",
  "groupDirectoryDerive", "groupWelcomeOpen", "groupPublisherProject", "groupPublisherScheduleRetry",
  "e2eeDeviceIdentityRequest", "webPushEnable", "webPushDisable", "webPushCheckActive", "webPushProbe", "webPushRecover", "mediaBinarySend",
  "vaultImportPick", "outboxQueue", "outboxFlush", "vaultExportRequest", "deviceHistoryCopyRequest",
];
const SENT = [
  "dmSealFailed", "dmSealed", "dmOpenFailed", "dmOpened", "roomSealFailed", "roomSealed", "roomOpenFailed",
  "roomOpened", "groupWelcomeOpened", "groupControlVerified", "groupDirectoryDerived", "groupPublisherIdentity",
  "e2eeDeviceIdentity", "outboxQueueFailed", "outboxQueued", "outboxFlushed", "vaultExported",
  "deviceHistoryCopyRows", "vaultStored", "wsClosed",
  "runtimeSendAccepted", "runtimeSendRejected", "runtimeSendUnconfirmed",
];

function harness(runtime) {
  const handlers = {};
  const sent = {};
  const ports = {};
  for (const name of SUBSCRIBED) ports[name] = { subscribe: (fn) => { handlers[name] = fn; } };
  for (const name of SENT) ports[name] = { send: (value) => { (sent[name] ||= []).push(value); } };
  OnyxPorts.wire({ ports }, runtime ? { runtime } : undefined);
  return { handlers, sent };
}

test("send outcomes are routed to the matching owner-fenced Elm port", () => {
  let sendOutcome;
  const h = harness({ subscribeSendOutcome(listener) { sendOutcome = listener; } });
  const event = { clientIntentId: "intent-1", ownerRef: "owner-1", accountGeneration: 2, connectionGeneration: 3 };
  sendOutcome({ ...event, outcome: "server-rejected", unexpectedField: "private runtime data" });
  sendOutcome({ ...event, outcome: "server-accepted" });
  sendOutcome({ ...event, outcome: "admitted-unconfirmed" });
  sendOutcome({ ...event, outcome: "server-rejected", connectionGeneration: "3" });
  sendOutcome({ ...event, outcome: "invalid" });
  assert.deepEqual(h.sent.runtimeSendRejected, [event]);
  assert.deepEqual(h.sent.runtimeSendAccepted, [event]);
  assert.deepEqual(h.sent.runtimeSendUnconfirmed, [event]);
});

for (const [label, runtime] of [["without a runtime", null], ["with the runtime", { ownerSnapshot: () => null, isPrivateRuntimeActive: () => true }]]) {
  test(`crypto-adjacent ports fail closed ${label}`, async () => {
    const h = harness(runtime);
    h.handlers.dmSealRequest({ target: "bob", keys: ["k"], plaintext: "secret", schedId: null });
    assert.deepEqual(h.sent.dmSealFailed, [{ target: "bob", keyChanged: false, schedId: null }]);
    assert.equal(h.sent.dmSealed, undefined, "never a sealed envelope from this side");

    h.handlers.dmOpenRequest({ peer: "bob", messageId: "m1", envelope: "ONYXDM1 x", runtimeOwnerRef: "o", accountGeneration: 0, connectionGeneration: 0 });
    assert.deepEqual(h.sent.dmOpenFailed, [{ peer: "bob", messageId: "m1", keyChanged: false }]);

    h.handlers.roomSealRequest({ room: "#r", plaintext: "secret" });
    assert.deepEqual(h.sent.roomSealFailed, [{ room: "#r", recoveryRequired: true, notProvisioned: true }]);
    h.handlers.roomOpenRequest({ room: "#r", messageId: "m2", envelope: "ONYXROOM1 x" });
    assert.deepEqual(h.sent.roomOpenFailed, [{ room: "#r", messageId: "m2", envelope: "ONYXROOM1 x" }]);

    h.handlers.groupWelcomeOpen({ key: "w", room: "#r", epoch: 2 });
    assert.equal(h.sent.groupWelcomeOpened[0].ok, false);
    h.handlers.groupControlInstall({ channel: "#r", epoch: 1, kind: "commit" });
    assert.equal(h.sent.groupControlVerified[0].signatureValid, false);
    h.handlers.groupDirectoryDerive({ account: "alice" });
    assert.deepEqual(h.sent.groupDirectoryDerived, [{ account: "alice", rows: [] }]);
    h.handlers.groupPublisherProject();
    assert.deepEqual(h.sent.groupPublisherIdentity, [null]);
    h.handlers.e2eeDeviceIdentityRequest();
    assert.deepEqual(h.sent.e2eeDeviceIdentity, [{ deviceId: "", publicKey: "" }]);

    for (const name of ["dmPublishKey", "groupPublisherScheduleRetry", "webPushEnable", "webPushDisable", "webPushCheckActive", "webPushProbe", "webPushRecover", "mediaBinarySend", "vaultImportPick"]) {
      assert.equal(h.handlers[name], undefined, `${name} must not be wired`);
    }

    h.handlers.outboxQueue({ target: "#r" });
    assert.deepEqual(h.sent.outboxQueueFailed, [{ target: "#r" }]);
    h.handlers.vaultExportRequest();
    assert.deepEqual(h.sent.vaultExported, [{ targets: 0, messages: 0 }]);
    h.handlers.deviceHistoryCopyRequest({ seq: 3 });
    assert.deepEqual(h.sent.deviceHistoryCopyRows, [{ seq: 3, exportedAt: "", json: "[]" }]);
  });
}


test("private report notes are read only for the current owner and cleared after admission", async () => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const owner = { ownerRef: "owner", accountGeneration: 2, connectionGeneration: 3 };
  const field = { value: "A private note" };
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    getElementById: (id) => id === "onyx-private-report-note" ? field : null,
  } });
  const requests = [];
  try {
    const h = harness({ ownerSnapshot: () => owner, privateReport: (request) => { requests.push(request); return request.action === "submit"; } });
    const intent = { ...owner, flow: "report-1", action: "submit", target: "bob", reason: "other" };
    h.handlers.runtimePrivateReport({ ...intent, connectionGeneration: 4 });
    assert.equal(requests.length, 0);
    h.handlers.runtimePrivateReport({ ...intent, action: "info" });
    assert.equal(requests[0].note, "");
    assert.equal(field.value, "A private note");
    h.handlers.runtimePrivateReport(intent);
    assert.equal(requests[1].note, "A private note");
    await Promise.resolve();
    assert.equal(field.value, "");
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else delete globalThis.document;
  }
});
