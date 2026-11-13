/* Vault search-mode preference smoke test — the
   `onyx:vault-search-mode` save gate persists only the three known modes.
   (The ports-side semantic/hybrid ranking engine only served the retired
   standalone v3 vault; the private runtime owns search now.)
   Run with:
     node --test elm/vaultSearchMode.smoke.mjs
   (from the repo root). Zero dependencies beyond node itself. */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("./ports.js");

test("mode saves persist only the three known modes", () => {
  const { wire } = globalThis.OnyxPorts;
  const store = {};
  let saveHandler = null;
  const stub = () => ({ subscribe() {} });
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
      vaultSearchModeSave: { subscribe(fn) { saveHandler = fn; } },
    },
  };
  globalThis.window = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
    },
  };
  try {
    wire(app);
    saveHandler({ mode: "semantic" });
    assert.equal(store["onyx:vault-search-mode"], "semantic");
    saveHandler({ mode: "bogus" });
    assert.equal(store["onyx:vault-search-mode"], "semantic");
    saveHandler(null);
    assert.equal(store["onyx:vault-search-mode"], "semantic");
  } finally {
    delete globalThis.window;
  }
});
