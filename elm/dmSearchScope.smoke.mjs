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

test("classify bridge answers through vaultDmPrivacyClassified", () => {
  const stub = () => ({ subscribe() {} });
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
  wire(app);
  assert.ok(classifyHandler, "bridge subscribes");
  // No retained v3 store to scan: the proof is the no-store `plain` commit.
  classifyHandler({ target: "dave" });
  assert.deepEqual(sent, [{ target: "dave", privacy: "plain" }]);
  // Empty or missing targets never answer.
  classifyHandler({ target: "" });
  classifyHandler(null);
  assert.equal(sent.length, 1);
});
