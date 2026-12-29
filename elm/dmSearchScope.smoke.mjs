/* DM search-scope smoke test — the `vaultClassifyDm` bridge: Elm
   withholds the query and asks for a proof; the host answers through
   `vaultDmPrivacyClassified`. The retired v3 row scan is gone; the
   bridge answers exactly what the shipped client (no v3 store) always
   answered.
   Run with:
     node --test elm/dmSearchScope.smoke.mjs
   (from the repo root). Zero dependencies beyond node itself. */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("./ports.js");
const { wire } = globalThis.OnyxPorts;

test("classify bridge fails closed without runtime and forwards runtime verdicts", async () => {
  const stub = () => ({ subscribe() {} });
  const makeApp = () => {
    let classifyHandler = null;
    const sent = [];
    const app = {
      ports: {
        wsConnect: stub(),
        wsSend: stub(),
        wsClose: stub(),
        vaultPut: stub(),
        vaultGet: stub(),
        passkeyCreate: stub(),
        passkeyGet: stub(),
        passkeySettleRequest: stub(),
        dmSealRequest: stub(),
        dmOpenRequest: stub(),
        dmPublishKey: stub(),
        roomSealRequest: stub(),
        roomOpenRequest: stub(),
        groupControlInstall: stub(),
        groupDirectoryDerive: stub(),
        guidesProgressRequest: stub(),
        guidesProgressStore: stub(),
        blocklistsSave: stub(),
        followedSave: stub(),
        vaultClassifyDm: { subscribe(fn) { classifyHandler = fn; } },
        vaultDmPrivacyClassified: { send(payload) { sent.push(payload); } },
      },
    };
    return { app, sent, getHandler: () => classifyHandler };
  };

  // Without a runtime scanner, fail closed to "unknown".
  const noRuntime = makeApp();
  wire(noRuntime.app);
  assert.ok(noRuntime.getHandler(), "bridge subscribes");
  noRuntime.getHandler()({ target: "dave" });
  assert.deepEqual(noRuntime.sent, [{ target: "dave", privacy: "unknown" }]);
  noRuntime.getHandler()({ target: "" });
  noRuntime.getHandler()(null);
  assert.equal(noRuntime.sent.length, 1);

  // With a runtime scanner, forward "encrypted" / "plain" and fail closed on rejection.
  const verdicts = { alice: Promise.resolve("encrypted"), bob: Promise.resolve("plain"), carol: Promise.reject(new Error("boom")), eve: Promise.resolve("bogus") };
  const fakeRuntime = {
    ownerSnapshot: () => ({}), isPrivateRuntimeActive: () => false, connect() {}, sendLine() {}, sendBinary() {},
    dispatchDomain() {}, flushOutgoing() {}, vaultPut() {}, vaultGet() {}, vaultGetAround() {}, vaultSearch() {},
    vaultClear() {}, openDmFromCurrentPeer() {}, captureSaslContext() {}, sendSaslPayload() {}, issueCredentialBundle() {},
    requestPrivatePassword() {}, requestPrivateAccountForm() {}, requestPrivateScheduledMessage() {},
    reportClientSafetyState() {}, settleNotificationNavigation() {},
    vaultClassifyTarget: (target) => verdicts[target],
  };
  const withRuntime = makeApp();
  wire(withRuntime.app, { runtime: fakeRuntime });
  for (const target of ["alice", "bob", "carol", "eve"]) {
    withRuntime.getHandler()({ target });
  }
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(withRuntime.sent, [
    { target: "alice", privacy: "encrypted" },
    { target: "bob", privacy: "plain" },
    { target: "carol", privacy: "unknown" },
    { target: "eve", privacy: "unknown" },
  ]);
});
