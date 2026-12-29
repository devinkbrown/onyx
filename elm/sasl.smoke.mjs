/* SASL ports smoke test — PLAIN UTF-8 blob, SCRAM-SHA-256 exchange, and
   failure paths, cross-checked against an independent node:crypto
   implementation (not the oracle's bytes).
   Run with:
     node --test elm/sasl.smoke.mjs
   (from the repo root). Zero dependencies beyond node itself. */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("./ports.js");
/* Test-only handle: published only when no window/document exists. */
const sasl = globalThis.OnyxPorts.__saslForTest;

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const ub64 = (str) => Buffer.from(str, "utf8").toString("base64");

test("timeout mirrors the oracle 15s guard", () => {
  assert.equal(sasl.timeoutMs, 15000);
});

test("PLAIN blob is UTF-8 \\0nick\\0pass and refused without a password", () => {
  sasl.setCredentials("alice", "pässwörd", false);
  assert.equal(
    sasl.plainPayload("alice"),
    ub64("\0alice\0pässwörd"),
    "must match Buffer UTF-8 base64, not Latin-1 btoa"
  );
  sasl.setCredentials("alice", "", false);
  assert.equal(sasl.plainPayload("alice"), null);
  sasl.clearCredentials();
  assert.equal(sasl.plainPayload("alice"), null);
});

/* Independent SCRAM-SHA-256 client-final, straight from the RFC
   construction (PBKDF2 -> ClientKey/StoredKey/ServerKey, proof xor). */
function independentFinal({ password, clientBare, serverFirst }) {
  const attrs = Object.fromEntries(
    serverFirst.split(",").map((atom) => [atom[0], atom.slice(2)])
  );
  const salt = Buffer.from(attrs.s, "base64");
  const iterations = parseInt(attrs.i, 10);
  const salted = crypto.pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = crypto.createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = crypto.createHash("sha256").update(clientKey).digest();
  const nonce = attrs.r;
  const withoutProof = `c=biws,r=${nonce}`;
  const authMessage = `${clientBare},${serverFirst},${withoutProof}`;
  const clientSig = crypto.createHmac("sha256", storedKey).update(authMessage).digest();
  const proof = Buffer.alloc(clientKey.length);
  for (let i = 0; i < proof.length; i++) proof[i] = clientKey[i] ^ clientSig[i];
  const serverKey = crypto.createHmac("sha256", salted).update("Server Key").digest();
  const serverSig = crypto.createHmac("sha256", serverKey).update(authMessage).digest();
  return { final: `${withoutProof},p=${b64(proof)}`, serverSig: b64(serverSig), nonce };
}

test("SCRAM full exchange matches the independent computation", async () => {
  sasl.setCredentials("user", "pencil", false);
  const first = sasl.scramFirst("user");
  assert.match(first.bare, /^n=user,r=[A-Za-z0-9\-_]+$/);
  assert.equal(Buffer.from(first.payload, "base64").toString("utf8"), `n,,${first.bare}`);

  const clientNonce = first.bare.split("r=")[1];
  const serverFirst = `r=${clientNonce}3rfcNHYJY1ZVvWVs7j,s=${b64(crypto.randomBytes(16))},i=4096`;
  const want = independentFinal({ password: "pencil", clientBare: first.bare, serverFirst });

  const out = await sasl.scramNext(ub64(serverFirst));
  assert.equal(out.kind, "send");
  assert.equal(Buffer.from(out.payload, "base64").toString("utf8"), want.final);

  const good = sasl.scramVerify(ub64(`v=${want.serverSig}`));
  assert.deepEqual(good, { kind: "verified" });

  // One-shot exchange: verifying again after success must fail.
  const replay = sasl.scramVerify(ub64(`v=${want.serverSig}`));
  assert.equal(replay.kind, "fail");

  // Wrong server signature fails on a fresh exchange.
  const first2 = sasl.scramFirst("user");
  const serverFirst2 = `r=${first2.bare.split("r=")[1]}srv2,s=${b64(crypto.randomBytes(16))},i=4096`;
  assert.equal((await sasl.scramNext(ub64(serverFirst2))).kind, "send");
  const bad = sasl.scramVerify(ub64("v=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="));
  assert.equal(bad.kind, "fail");
  assert.match(bad.reason, /server signature mismatch/);
});

test("SCRAM fails closed on hostile challenges", async () => {
  sasl.setCredentials("user", "pencil", false);

  const noExchange = await sasl.scramNext(ub64("r=x,s=eA==,i=4096"));
  assert.equal(noExchange.kind, "fail");

  sasl.scramFirst("user");
  const badB64 = await sasl.scramNext("!!not-base64!!");
  assert.equal(badB64.kind, "fail");
  assert.match(badB64.reason, /invalid challenge encoding/);

  const first = sasl.scramFirst("user");
  const clientNonce = first.bare.split("r=")[1];
  const wrongNonce = await sasl.scramNext(ub64(`r=wrong,s=${b64(crypto.randomBytes(8))},i=4096`));
  assert.equal(wrongNonce.kind, "fail");
  assert.match(wrongNonce.reason, /server nonce mismatch/);
  assert.ok(!clientNonce.includes("wrong"));

  const first2 = sasl.scramFirst("user");
  const nonce2 = first2.bare.split("r=")[1];
  const serverFirst2 = `r=${nonce2}extra,s=${b64(crypto.randomBytes(8))},i=4096`;
  const ok = await sasl.scramNext(ub64(serverFirst2));
  assert.equal(ok.kind, "send");
  const rejected = sasl.scramVerify(ub64("e=invalid-proof"));
  assert.equal(rejected.kind, "fail");
  assert.match(rejected.reason, /server rejected proof/);
});

test("clearCredentials retires an in-flight SCRAM exchange at every step", async () => {
  sasl.setCredentials("user", "pencil", false);
  const first = sasl.scramFirst("user");
  const nonce = first.bare.split("r=")[1];
  const serverFirst = `r=${nonce}srv,s=${b64(crypto.randomBytes(16))},i=4096`;
  sasl.clearCredentials();
  const afterClear = await sasl.scramNext(ub64(serverFirst));
  assert.equal(afterClear.kind, "fail");
  assert.match(afterClear.reason, /no SCRAM exchange in flight/);
  assert.equal(sasl.plainPayload("user"), null);

  /* Mid-exchange: the client-final was computed, then the credentials are
     cleared; the server-final can no longer verify against the old state. */
  sasl.setCredentials("user", "pencil", false);
  const second = sasl.scramFirst("user");
  const nonce2 = second.bare.split("r=")[1];
  const serverFirst2 = `r=${nonce2}srv,s=${b64(crypto.randomBytes(16))},i=4096`;
  const want = independentFinal({ password: "pencil", clientBare: second.bare, serverFirst: serverFirst2 });
  const final = await sasl.scramNext(ub64(serverFirst2));
  assert.equal(final.kind, "send");
  sasl.clearCredentials();
  const verify = await sasl.scramNext(ub64(`v=${want.serverSig}`));
  assert.equal(verify.kind, "fail");
  assert.equal(sasl.scramVerify(ub64(`v=${want.serverSig}`)).kind, "fail");

  /* Re-storing credentials (a new login attempt) also starts clean. */
  sasl.setCredentials("user", "pencil", false);
  sasl.scramFirst("user");
  sasl.setCredentials("other", "secret", false);
  const replaced = await sasl.scramNext(ub64(serverFirst));
  assert.equal(replaced.kind, "fail");
  assert.match(replaced.reason, /no SCRAM exchange in flight/);
  sasl.clearCredentials();
});

test("constant-time compare is length-strict", () => {
  assert.equal(sasl.equal("abc", "abc"), true);
  assert.equal(sasl.equal("abc", "abd"), false);
  assert.equal(sasl.equal("abc", "ab"), false);
});

test("the SASL holder is not published on the page global", () => {
  assert.equal(globalThis.OnyxPorts.sasl, undefined);
  assert.ok(!Object.keys(globalThis.OnyxPorts).includes("__saslForTest"), "test handle must be non-enumerable");
  assert.equal(typeof sasl.plainPayload, "function");
});

test("no enumerable path from window.OnyxPorts reaches the held password", () => {
  sasl.setCredentials("alice", "hunter2", false);
  const seen = new Set();
  const leaks = [];
  const walk = (value, path, depth) => {
    if (!value || (typeof value !== "object" && typeof value !== "function") || seen.has(value) || depth > 4) return;
    seen.add(value);
    for (const key of Object.keys(value)) {
      let child;
      try { child = value[key]; } catch (_err) { continue; }
      if (child === sasl.plainPayload || key === "plainPayload") leaks.push(`${path}.${key}`);
      walk(child, `${path}.${key}`, depth + 1);
    }
  };
  walk(globalThis.OnyxPorts, "OnyxPorts", 0);
  assert.deepEqual(leaks, []);
  sasl.clearCredentials();
});

/* ports-2: a second `wire()` call (reachable from any main-world script
   through OnyxPorts.wire) must get its own empty holder, never the
   password the first wired app stored. */
function fakeApp() {
  const handlers = {};
  const sent = {};
  const ports = {};
  /* The ports wire() subscribes to unconditionally, plus the SASL trio. */
  const names = ["wsConnect", "wsSend", "wsClose", "vaultPut", "vaultGet", "passkeyCreate", "passkeyGet",
    "passkeySettleRequest", "dmSealRequest", "dmOpenRequest", "roomSealRequest", "roomOpenRequest",
    "groupControlInstall", "groupDirectoryDerive", "saslStoreCredentials", "saslRespond", "saslFailed"];
  for (const name of names) {
    ports[name] = {
      subscribe: (fn) => { handlers[name] = fn; },
      send: (v) => { (sent[name] ||= []).push(v); },
    };
  }
  return { app: { ports }, handlers, sent };
}
function fakeRuntime(payloads) {
  const ctx = {};
  const base = {
    captureSaslContext: () => ctx,
    isSaslContextCurrent: () => true,
    sendSaslPayload: (p) => { payloads.push(p); return { kind: "transport-admitted" }; },
    clearSaslContext: () => {},
  };
  return new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => null) });
}

test("a second wire() cannot drive SASL with the first app's password", () => {
  const savedDoc = globalThis.document;
  const input = { value: "hunter2" };
  globalThis.document = { getElementById: (id) => (id === "sasl-password" ? input : null) };
  try {
    const first = fakeApp();
    const firstPayloads = [];
    globalThis.OnyxPorts.wire(first.app, { runtime: fakeRuntime(firstPayloads) });
    first.handlers.saslStoreCredentials({ account: "alice", hasClientCert: false });
    assert.equal(input.value, "", "the DOM field is cleared once read");
    first.handlers.saslRespond({ mech: "PLAIN", nick: "alice", param: "+" });
    assert.deepEqual(firstPayloads, [ub64("\0alice\0hunter2")], "the first app holds the password");

    const second = fakeApp();
    const stolen = [];
    globalThis.OnyxPorts.wire(second.app, { runtime: fakeRuntime(stolen) });
    second.handlers.saslRespond({ mech: "PLAIN", nick: "x", param: "+" });
    assert.deepEqual(stolen, [], "sendSaslPayload is never called for the rewired app");
    assert.deepEqual(second.sent.saslFailed, [{ reason: "SASL authentication failed: no password held" }]);
  } finally {
    if (savedDoc === undefined) delete globalThis.document; else globalThis.document = savedDoc;
  }
});

test("each SASL holder starts empty", () => {
  sasl.setCredentials("alice", "hunter2", false);
  const fresh = sasl.createHolder();
  assert.equal(fresh.plainPayload("alice"), null);
  sasl.clearCredentials();
});

async function serverFirstFails(serverFirstFor, reason) {
  sasl.setCredentials("user", "pencil", false);
  const first = sasl.scramFirst("user");
  const nonce = first.bare.split("r=")[1];
  const out = await sasl.scramNext(ub64(serverFirstFor(nonce)));
  assert.equal(out.kind, "fail", `expected fail for ${serverFirstFor(nonce)}`);
  if (reason) assert.match(out.reason, reason);
  /* The exchange is retired: a follow-up challenge has nothing in flight. */
  const after = await sasl.scramNext(ub64(serverFirstFor(nonce)));
  assert.equal(after.kind, "fail");
  assert.match(after.reason, /no SCRAM exchange in flight/);
}

test("SCRAM refuses missing or out-of-range iteration counts", async () => {
  const salt = b64(crypto.randomBytes(16));
  await serverFirstFails((n) => `r=${n}srv,s=${salt}`, /iteration count/);
  await serverFirstFails((n) => `r=${n}srv,s=${salt},i=0`, /iteration count/);
  await serverFirstFails((n) => `r=${n}srv,s=${salt},i=1`, /iteration count/);
  await serverFirstFails((n) => `r=${n}srv,s=${salt},i=4095`, /iteration count/);
  await serverFirstFails((n) => `r=${n}srv,s=${salt},i=1000000000`, /iteration count/);
  await serverFirstFails((n) => `r=${n}srv,s=${salt},i=600001`, /iteration count/);
  await serverFirstFails((n) => `r=${n}srv,s=${salt},i=04096`, /iteration count/);
  await serverFirstFails((n) => `r=${n}srv,s=${salt},i=4096x`, /iteration count/);
});

test("SCRAM refuses an echoed nonce, an m= extension and an empty salt", async () => {
  const salt = b64(crypto.randomBytes(16));
  await serverFirstFails((n) => `r=${n},s=${salt},i=4096`, /server nonce mismatch/);
  await serverFirstFails((n) => `m=ext,r=${n}srv,s=${salt},i=4096`, /mandatory extension/);
  await serverFirstFails((n) => `r=${n}srv,s=,i=4096`, /invalid salt/);
  await serverFirstFails((n) => `r=${n}srv,i=4096`, /invalid salt/);
});

test("SCRAM accepts the RFC 7677 floor and the ceiling", async () => {
  sasl.setCredentials("user", "pencil", false);
  const first = sasl.scramFirst("user");
  const nonce = first.bare.split("r=")[1];
  const serverFirst = `r=${nonce}srv,s=${b64(crypto.randomBytes(16))},i=600000`;
  const want = independentFinal({ password: "pencil", clientBare: first.bare, serverFirst });
  const out = await sasl.scramNext(ub64(serverFirst));
  assert.equal(out.kind, "send");
  assert.equal(Buffer.from(out.payload, "base64").toString("utf8"), want.final);
  sasl.clearCredentials();
});

test("SCRAM client-first escapes '=' and ',' in the saslname", () => {
  sasl.clearCredentials();
  assert.equal(sasl.scramFirst("a=b,c", "NONCE").payload, null);
  sasl.setCredentials("a=b,c", "pencil", false);
  const first = sasl.scramFirst("a=b,c", "NONCE");
  assert.equal(first.bare, "n=a=3Db=2Cc,r=NONCE");
  sasl.clearCredentials();
});
