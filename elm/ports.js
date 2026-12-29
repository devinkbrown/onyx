/* Onyx Elm port implementations. The Elm side stays pure and
   fail-closed; every browser effect crosses one of these ports. The
   private runtime (`elm/runtime`, `window.OnyxRuntime`) owns the IRC
   socket, the owner-scoped history vault, credentials and every DM/room
   key: `index.html` always wires with `requirePrivateRuntime: true`, and
   the ports that touch those resources forward to the runtime or fail
   closed. There is no standalone (runtime-less) vault, socket or crypto
   path here any more. VAULT_KEEP is the default retention (400 rows per
   conversation) reported to Elm unless `onyx:vault-retention-policy`
   says otherwise. */

(function (global) {
  "use strict";

  var VAULT_KEEP = 400;
  function normalizeRuntimeLine(line) {
    if (typeof line !== "string") return null;
    var normalized = line.endsWith("\r\n") ? line.slice(0, -2) : line;
    return normalized.length > 0 && !/[\r\n\u0000]/u.test(normalized) ? normalized : null;
  }
  /* Vault retention policy — the sanitizer mirrors the pure oracle
     `src/lib/vault/retentionPolicy.ts` (Elm `Retention` is the shared
     truth). It only replays the stored `onyx:vault-retention-policy`
     value to Elm; the runtime's owner-scoped store does the pruning. */
  var RETENTION_MAX_KEEP = 5000;
  var RETENTION_MAX_AGE_DAYS = 3650;
  var RETENTION_POLICY_KEY = "onyx:vault-retention-policy";

  function sanitizeRetentionKeep(value, fallback) {
    if (typeof value !== "number" || !isFinite(value) || value < 0) return fallback;
    return Math.min(Math.floor(value), RETENTION_MAX_KEEP);
  }

  function sanitizeRetentionPolicy(policy) {
    var raw = (policy && typeof policy === "object" && !Array.isArray(policy)) ? policy : {};
    var out = { keep: sanitizeRetentionKeep(raw.keep, VAULT_KEEP) };
    var overrides = raw.perChannel;
    if (overrides && typeof overrides === "object" && !Array.isArray(overrides)) {
      var perChannel = {};
      Object.keys(overrides).forEach(function (rawKey) {
        var v = overrides[rawKey];
        if (typeof v !== "number" || !isFinite(v) || v < 0) return;
        perChannel[String(rawKey).toLowerCase()] = Math.min(Math.floor(v), RETENTION_MAX_KEEP);
      });
      if (Object.keys(perChannel).length > 0) out.perChannel = perChannel;
    }
    var age = raw.maxAgeDays;
    if (typeof age === "number" && isFinite(age) && age > 0) {
      out.maxAgeDays = Math.min(age, RETENTION_MAX_AGE_DAYS);
    }
    return out;
  }

  function readRetentionPolicy() {
    try {
      var store = (typeof global.localStorage !== "undefined") ? global.localStorage : null;
      var raw = store ? store.getItem(RETENTION_POLICY_KEY) : null;
      if (!raw) return { keep: VAULT_KEEP };
      var parsed = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { keep: VAULT_KEEP };
      return sanitizeRetentionPolicy(parsed);
    } catch (err) {
      return { keep: VAULT_KEEP };
    }
  }

  /* DM search-scope proof (fail-closed): scans the private runtime's owned
     vault for encrypted rows on `target`. Without a runtime scanner, answers
     `"unknown"` so sensitive search queries never leak to the server. */
  function classifyVaultDm(runtime, target, onDone) {
    if (!target || !runtime || typeof runtime.vaultClassifyTarget !== "function") {
      onDone("unknown");
      return;
    }
    try {
      Promise.resolve(runtime.vaultClassifyTarget(target)).then(function (verdict) {
        onDone(verdict === "encrypted" || verdict === "plain" ? verdict : "unknown");
      }, function () {
        onDone("unknown");
      });
    } catch (err) {
      onDone("unknown");
    }
  }

  /* Resume credential bytes are owned by the private runtime module. */

  /* SASL credential exchange, mirroring `client.ts`: secrets live here,
     never in Elm state. Elm owns mechanism selection and exchange state;
     this side holds the password, computes
     the PLAIN blob (UTF-8, since `btoa` is Latin-1 only), and runs the
     SCRAM-SHA-256 exchange (WebCrypto PBKDF2/HMAC) with its own challenge
     state. Answers go directly to the private transport / saslFailed. */
  var SASL_TIMEOUT_MS = 15000;

  function b64encodeUtf8(value) {
    var bytes = new TextEncoder().encode(String(value));
    var binary = "";
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function b64encodeBytes(bytes) {
    var binary = "";
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function b64decodeBytes(b64) {
    var binary = atob(String(b64));
    var out = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  function scramNonce() {
    var arr = new Uint8Array(18);
    var webcrypto = globalThis.crypto || (typeof require !== "undefined" ? require("crypto").webcrypto : null);
    webcrypto.getRandomValues(arr);
    return b64encodeBytes(arr).replace(/[+/=]/g, function (c) {
      return c === "+" ? "-" : c === "/" ? "_" : "";
    });
  }

  /* Length-independent, content-constant-time base64 comparison for the
     SCRAM ServerSignature, mirroring `constantTimeEqual`. */
  function scramEqual(a, b) {
    if (a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  var SCRAM_MIN_ITERATIONS = 4096;
  var SCRAM_MAX_ITERATIONS = 600000;
  function scramParams(mech) {
    return mech === "SCRAM-SHA-512" ? { hash: "SHA-512", bits: 512 } : { hash: "SHA-256", bits: 256 };
  }
  async function scramHmac(keyData, data, hashName) {
    var subtle = globalThis.crypto.subtle;
    var key = await subtle.importKey("raw", keyData, { name: "HMAC", hash: hashName || "SHA-256" }, false, ["sign"]);
    return new Uint8Array(await subtle.sign("HMAC", key, data));
  }

  /* One SASL holder per wired app. The password lives only in this
     closure: a second `wire()` call (any main-world script can reach
     `OnyxPorts.wire`) gets a fresh, empty holder and so can never drive
     an exchange that reads the first app's password. */
  function createSaslHolder() {
    var saslCreds = { account: "", password: "", hasClientCert: false };
    var scramExchange = null;
    var sasl = {
      timeoutMs: SASL_TIMEOUT_MS,
      setCredentials: function (account, password, hasClientCert) {
        saslCreds = {
          account: String(account || ""),
          password: typeof password === "string" ? password : "",
          hasClientCert: Boolean(hasClientCert),
        };
        scramExchange = null;
      },
      clearCredentials: function () {
        saslCreds = { account: "", password: "", hasClientCert: false };
        scramExchange = null;
      },
      /* RFC 4616 `\0authcid\0passwd`, UTF-8 encoded. Null when no password. */
      plainPayload: function (nick) {
        if (!saslCreds.password) return null;
        return b64encodeUtf8("\0" + String(nick) + "\0" + saslCreds.password);
      },
      scramFirst: function (nick, nonceOverride, mech) {
        if (!saslCreds.password) {
          scramExchange = null;
          return { bare: "", payload: null };
        }
        var nonce = nonceOverride || scramNonce();
        /* RFC 5802 saslname: '=' -> '=3D' first, then ',' -> '=2C'. */
        var saslName = String(nick).replace(/=/g, "=3D").replace(/,/g, "=2C");
        var bare = "n=" + saslName + ",r=" + nonce;
        scramExchange = { nick: String(nick), clientFirstBare: bare, nonce: nonce, mech: mech === "SCRAM-SHA-512" ? "SCRAM-SHA-512" : "SCRAM-SHA-256", expectedServerSig: undefined };
        return { bare: bare, payload: b64encodeUtf8("n,," + bare) };
      },
      hasPendingVerify: function () {
        return scramExchange !== null && scramExchange.expectedServerSig !== undefined;
      },
      scramNext: async function (challengeB64) {
        var state = scramExchange;
        if (!state) return { kind: "fail", reason: "SASL authentication failed: no SCRAM exchange in flight" };
        if (state.expectedServerSig !== undefined) return sasl.scramVerify(challengeB64);
        return sasl.scramFinal(challengeB64);
      },
      scramFinal: async function (challengeB64) {
        var state = scramExchange;
        if (!state) return { kind: "fail", reason: "SASL authentication failed: no SCRAM exchange in flight" };
        if (!saslCreds.password) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: no password held" };
        }
        var serverFirst;
        try {
          serverFirst = new TextDecoder("utf-8", { fatal: true }).decode(b64decodeBytes(String(challengeB64)));
        } catch (err) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: SCRAM: invalid challenge encoding" };
        }
        var parts = {};
        var atoms = serverFirst.split(",");
        for (var i = 0; i < atoms.length; i++) {
          var atom = atoms[i];
          /* RFC 5802: a mandatory extension (m=) we do not understand must
             abort the exchange. */
          if (atom.slice(0, 2) === "m=") {
            scramExchange = null;
            return { kind: "fail", reason: "SASL authentication failed: SCRAM: unsupported mandatory extension" };
          }
          if (atom.length > 2 && atom.charAt(1) === "=") parts[atom.charAt(0)] = atom.slice(2);
        }
        var serverNonce = parts.r || "";
        var saltB64 = parts.s || "";
        /* Bound the iteration count: below the RFC 7677 floor is a downgrade,
           and an unbounded value pins a PBKDF2 derivation long after the SASL
           guard has fired. A missing count fails rather than defaulting. */
        var iterText = parts.i;
        var iterations = typeof iterText === "string" && /^[1-9][0-9]{0,6}$/.test(iterText)
          ? parseInt(iterText, 10)
          : NaN;
        if (!(iterations >= SCRAM_MIN_ITERATIONS && iterations <= SCRAM_MAX_ITERATIONS)) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: SCRAM: iteration count out of range" };
        }
        if (serverNonce.length <= state.nonce.length || serverNonce.indexOf(state.nonce) !== 0) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: SCRAM: server nonce mismatch" };
        }
        var salt;
        try {
          salt = b64decodeBytes(saltB64);
        } catch (err) {
          salt = null;
        }
        if (!salt || salt.length === 0) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: SCRAM: invalid salt" };
        }
        try {
          var enc = new TextEncoder();
          var subtle = globalThis.crypto.subtle;
          var params = scramParams(state.mech);
          var rawKey = await subtle.importKey("raw", enc.encode(saslCreds.password), "PBKDF2", false, ["deriveBits"]);
          var saltedBits = await subtle.deriveBits(
            { name: "PBKDF2", hash: params.hash, salt: salt, iterations: iterations },
            rawKey,
            params.bits
          );
          var saltedPass = new Uint8Array(saltedBits);
          var clientKey = await scramHmac(saltedPass, enc.encode("Client Key"), params.hash);
          var storedKey = new Uint8Array(await subtle.digest(params.hash, clientKey));
          var withoutProof = "c=biws,r=" + serverNonce;
          var authMessage = state.clientFirstBare + "," + serverFirst + "," + withoutProof;
          var clientSig = await scramHmac(storedKey, enc.encode(authMessage), params.hash);
          var proof = new Uint8Array(clientKey.length);
          for (var j = 0; j < proof.length; j++) proof[j] = clientKey[j] ^ clientSig[j];
          var serverKey = await scramHmac(saltedPass, enc.encode("Server Key"), params.hash);
          var serverSig = await scramHmac(serverKey, enc.encode(authMessage), params.hash);
          state.expectedServerSig = b64encodeBytes(serverSig);
          var clientFinal = withoutProof + ",p=" + b64encodeBytes(proof);
          return { kind: "send", payload: b64encodeUtf8(clientFinal) };
        } catch (err) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: SCRAM error: " + (err && err.message ? err.message : err) };
        }
      },
      scramVerify: function (challengeB64) {
        var state = scramExchange;
        var expected = state ? state.expectedServerSig : undefined;
        if (expected === undefined) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: invalid server-final encoding" };
        }
        var serverFinal;
        try {
          serverFinal = new TextDecoder("utf-8", { fatal: true }).decode(b64decodeBytes(String(challengeB64)));
        } catch (err) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: invalid server-final encoding" };
        }
        if (serverFinal.indexOf("e=") === 0 || serverFinal.indexOf(",e=") !== -1) {
          scramExchange = null;
          return { kind: "fail", reason: "SASL authentication failed: server rejected proof" };
        }
        var match = /^v=([A-Za-z0-9+/]+={0,2})$/.exec(serverFinal);
        var received = match ? match[1] : undefined;
        scramExchange = null;
        if (received === undefined || !scramEqual(received, expected)) {
          return { kind: "fail", reason: "SASL authentication failed: server signature mismatch" };
        }
        return { kind: "verified" };
      },
    };
    return sasl;
  }

  /* 15s guard against a server that never answers AUTHENTICATE,
     mirroring the oracle's `_saslTimer`. Elm owns the exchange state;
     this only fires `saslTimeout`. */
  function createSaslGuard(app) {
    var timer = null;
    return {
      start: function () {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(function () {
          timer = null;
          try { app.ports.saslTimeout.send(null); } catch (err) { /* port gone */ }
        }, SASL_TIMEOUT_MS);
      },
      clear: function () {
        if (timer !== null) { clearTimeout(timer); timer = null; }
      },
    };
  }

  /* Saved searches — local-first named vault queries in their own sibling
     database (`onyx-vault-searches`, never the primary vault store).
     Mirrors `savedSearches.ts`: dumb storage of user-entered
     label/query/mode/createdAt only, bounded at 50 rows (oldest pruned),
     upsert-by-label, idempotent import merge, readback-verified writes,
     and metadata-only cross-tab invalidation (revision/reason/count —
     never labels or query text cross tabs). Owner-scoped databases and
     the 8-handle LRU are narrowed to the single default database: the
     Elm client has no device-memory-owner machinery. */
  var SEARCH_DB_NAME = "onyx-vault-searches";
  var SEARCH_DB_VERSION = 1;
  var SEARCH_STORE = "saved_searches";
  var SAVED_SEARCH_CAP = 50;
  var MAX_SEARCH_LABEL_LEN = 120;
  var MAX_SEARCH_QUERY_LEN = 512;
  var MAX_SEARCH_ID_LEN = 128;
  var SEARCH_SCAN_LIMIT = SAVED_SEARCH_CAP * 4;
  var MAX_SEARCH_FUTURE_MS = 24 * 60 * 60 * 1000;
  var MAX_SEARCH_SEQ = 2147483647;
  var SEARCH_SYNC_CHANNEL = "onyx:saved-searches:v1";
  var SEARCH_SYNC_STORAGE_KEY = "onyx:saved-searches:sync:v1";
  var MAX_SYNC_MESSAGE_LENGTH = 512;
  var MAX_TRACKED_SOURCES = 32;
  var MAX_SYNC_COUNT = 50;
  var SYNC_SOURCE_RE = /^[A-Za-z0-9_-]{8,64}$/;
  var SYNC_MESSAGE_KEYS = ["count", "reason", "revision", "source", "version"];

  var searchSeq = 0;

  function isSearchRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  function normalizeSearchLabel(label) {
    return String(label).trim().toLocaleLowerCase();
  }

  /* Boundary validation: trimmed fields or null (empty/overlong/bad mode). */
  function validateSearchInput(input) {
    if (!isSearchRecord(input)) return null;
    if (typeof input.label !== "string" || input.label.length > MAX_SEARCH_LABEL_LEN + 32) return null;
    if (typeof input.query !== "string" || input.query.length > MAX_SEARCH_QUERY_LEN + 32) return null;
    var label = input.label.trim();
    var query = input.query.trim();
    var mode = input.mode;
    if (!label || label.length > MAX_SEARCH_LABEL_LEN) return null;
    if (!query || query.length > MAX_SEARCH_QUERY_LEN) return null;
    if (mode !== "exact" && mode !== "semantic" && mode !== "hybrid") return null;
    return { label: label, query: query, mode: mode };
  }

  function sanitizeSearchId(value) {
    if (typeof value !== "string" || value.length > MAX_SEARCH_ID_LEN) return null;
    var id = value.trim();
    if (!id || id.length > MAX_SEARCH_ID_LEN || /[\u0000-\u001f\u007f]/.test(id)) return null;
    return id;
  }

  function genSearchId() {
    return "ss-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }

  function uniqueSearchId(usedIds) {
    for (var attempt = 0; attempt < 8; attempt++) {
      var candidate = genSearchId();
      if (!usedIds.has(candidate)) return candidate;
    }
    var prefix = "ss-" + Date.now().toString(36) + "-";
    for (var suffix = 1; suffix <= SEARCH_SCAN_LIMIT + 1; suffix++) {
      var numbered = prefix + suffix.toString(36);
      if (!usedIds.has(numbered)) return numbered;
    }
    return prefix + Math.max(1, nextSearchSeq([])).toString(36);
  }

  function validSearchSequence(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_SEARCH_SEQ;
  }

  function nextSearchSeq(rows) {
    var storedMax = 0;
    for (var i = 0; i < rows.length; i++) {
      if (typeof rows[i].seq === "number" && rows[i].seq > storedMax) storedMax = rows[i].seq;
    }
    searchSeq = Math.max(searchSeq, storedMax);
    searchSeq = searchSeq >= MAX_SEARCH_SEQ ? 1 : searchSeq + 1;
    return searchSeq;
  }

  function validStoredTimestamp(value, now) {
    var at = now === undefined ? Date.now() : now;
    return typeof value === "number" && isFinite(value) && value >= 0 && value <= at + MAX_SEARCH_FUTURE_MS;
  }

  function safeImportedTimestamp(value, now) {
    var at = now === undefined ? Date.now() : now;
    var parsed = NaN;
    if (typeof value === "number") parsed = value;
    else if (typeof value === "string" && value.length <= 64) parsed = Date.parse(value);
    return isFinite(parsed) && parsed >= 0 && parsed <= at + MAX_SEARCH_FUTURE_MS ? parsed : at;
  }

  function reviveStoredSearch(raw) {
    if (!isSearchRecord(raw)) return null;
    var id = sanitizeSearchId(raw.id);
    var input = validateSearchInput(raw);
    if (!id || raw.id !== id || !input || !validStoredTimestamp(raw.createdAt)) return null;
    var seq = raw.seq === undefined ? 0 : validSearchSequence(raw.seq) ? raw.seq : null;
    if (seq === null) return null;
    return { id: id, label: input.label, query: input.query, mode: input.mode, createdAt: raw.createdAt, seq: seq };
  }

  function toPublicSearch(row) {
    return { id: row.id, label: row.label, query: row.query, mode: row.mode, createdAt: row.createdAt };
  }

  /* Newest first: createdAt desc, monotonic seq breaks same-ms ties. */
  function sortSearchesNewestFirst(rows) {
    return rows.slice().sort(function (a, b) {
      return b.createdAt - a.createdAt || b.seq - a.seq;
    });
  }

  function sameStoredSearch(left, right) {
    return left.id === right.id
      && left.label === right.label
      && left.query === right.query
      && left.mode === right.mode
      && left.createdAt === right.createdAt
      && left.seq === right.seq;
  }

  var searchDbPromise = null;

  function openSearchDb() {
    if (searchDbPromise) return searchDbPromise;
    searchDbPromise = new Promise(function (resolve) {
      var finish = function (db) {
        if (!db) {
          if (searchDbPromise) searchDbPromise = null;
          resolve(null);
          return;
        }
        resolve(db);
      };
      try {
        if (typeof indexedDB === "undefined") {
          finish(null);
          return;
        }
        var req = indexedDB.open(SEARCH_DB_NAME, SEARCH_DB_VERSION);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(SEARCH_STORE)) {
            db.createObjectStore(SEARCH_STORE, { keyPath: "id" });
          }
        };
        req.onsuccess = function () {
          var db = req.result;
          var drop = function () {
            if (searchDbPromise) searchDbPromise = null;
            try { db.close(); } catch (err) { /* already closed */ }
          };
          db.onversionchange = drop;
          db.onclose = function () { if (searchDbPromise) searchDbPromise = null; };
          finish(db);
        };
        req.onerror = function () { finish(null); };
        req.onblocked = function () { finish(null); };
      } catch (err) {
        finish(null);
      }
    });
    return searchDbPromise;
  }

  function searchTxDone(tx) {
    return new Promise(function (resolve) {
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { resolve(false); };
      tx.onabort = function () { resolve(false); };
    });
  }

  function getSearchRows(db) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(SEARCH_STORE, "readonly");
        var store = tx.objectStore(SEARCH_STORE);
        var rowsRequest = store.getAll(undefined, SEARCH_SCAN_LIMIT);
        var keysRequest = store.getAllKeys(undefined, SEARCH_SCAN_LIMIT);
        var countRequest = store.count();
        var rows = [];
        var keys = [];
        var physicalCount = 0;
        var failed = false;
        rowsRequest.onsuccess = function () { rows = rowsRequest.result || []; };
        rowsRequest.onerror = function () { failed = true; };
        keysRequest.onsuccess = function () { keys = keysRequest.result || []; };
        keysRequest.onerror = function () { failed = true; };
        countRequest.onsuccess = function () { physicalCount = countRequest.result; };
        countRequest.onerror = function () { failed = true; };
        tx.oncomplete = function () {
          if (failed || rows.length !== keys.length) {
            resolve(null);
            return;
          }
          var entries = rows.map(function (raw, index) {
            return { key: keys[index], row: reviveStoredSearch(raw) };
          });
          var valid = [];
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].row) valid.push(entries[i].row);
          }
          resolve({
            entries: entries,
            rows: valid,
            physicalCount: physicalCount,
            truncated: physicalCount > SEARCH_SCAN_LIMIT,
          });
        };
        tx.onerror = function () { resolve(null); };
        tx.onabort = function () { resolve(null); };
      } catch (err) {
        resolve(null);
      }
    });
  }

  function getStoredSearchRow(db, id) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(SEARCH_STORE, "readonly");
        var req = tx.objectStore(SEARCH_STORE).get(id);
        var row = null;
        req.onsuccess = function () { row = reviveStoredSearch(req.result); };
        req.onerror = function () { row = null; };
        tx.oncomplete = function () { resolve(row); };
        tx.onerror = function () { resolve(null); };
        tx.onabort = function () { resolve(null); };
      } catch (err) {
        resolve(null);
      }
    });
  }

  function hasSearchRow(db, id) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(SEARCH_STORE, "readonly");
        var req = tx.objectStore(SEARCH_STORE).getKey(id);
        req.onsuccess = function () { resolve(req.result !== undefined); };
        req.onerror = function () { resolve(true); };
        tx.onabort = function () { resolve(true); };
      } catch (err) {
        resolve(false);
      }
    });
  }

  /* Newest-first public rows, deduped by normalized label, capped. */
  function publicSearchRows(read) {
    var deduped = [];
    var labels = {};
    var ordered = sortSearchesNewestFirst(read.rows);
    for (var i = 0; i < ordered.length; i++) {
      var label = normalizeSearchLabel(ordered[i].label);
      if (labels[label]) continue;
      labels[label] = true;
      deduped.push(ordered[i]);
      if (deduped.length >= SAVED_SEARCH_CAP) break;
    }
    return deduped.map(toPublicSearch);
  }

  /* Delete entries beyond the cap, oldest first; verify the bound after. */
  async function pruneSearches(db) {
    try {
      var read = await getSearchRows(db);
      if (!read || read.truncated) return false;
      var keepIds = {};
      var keepCount = 0;
      var labels = {};
      var ordered = sortSearchesNewestFirst(read.rows);
      for (var i = 0; i < ordered.length; i++) {
        var label = normalizeSearchLabel(ordered[i].label);
        if (labels[label] || keepCount >= SAVED_SEARCH_CAP) continue;
        labels[label] = true;
        keepIds[ordered[i].id] = true;
        keepCount++;
      }
      var doomed = [];
      for (var j = 0; j < read.entries.length; j++) {
        var entry = read.entries[j];
        if (!entry.row || !keepIds[entry.row.id]) doomed.push(entry.key);
      }
      if (doomed.length === 0) return read.physicalCount <= SAVED_SEARCH_CAP;
      var tx = db.transaction(SEARCH_STORE, "readwrite");
      var store = tx.objectStore(SEARCH_STORE);
      for (var k = 0; k < doomed.length; k++) store.delete(doomed[k]);
      if (!await searchTxDone(tx)) return false;
      var verified = await getSearchRows(db);
      if (!verified || verified.truncated) return false;
      if (verified.physicalCount > SAVED_SEARCH_CAP) return false;
      for (var m = 0; m < verified.entries.length; m++) {
        if (!verified.entries[m].row) return false;
      }
      return publicSearchRows(verified).length === verified.physicalCount;
    } catch (err) {
      return false;
    }
  }

  var searchChangeRevision = 0;
  var searchSyncState = null;

  function searchSyncSourceId() {
    try {
      if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
      }
    } catch (err) { /* fall through to the tab-identity fallback */ }
    return "tab-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
  }

  /* Strict allowlist: exact keys, version 1, well-formed source,
     positive-safe revision, known reason, bounded count. Metadata only. */
  function parseSearchSyncMessage(value) {
    if (!isSearchRecord(value)) return null;
    var keys = Object.keys(value).sort();
    if (keys.length !== SYNC_MESSAGE_KEYS.length) return null;
    for (var i = 0; i < SYNC_MESSAGE_KEYS.length; i++) {
      if (keys[i] !== SYNC_MESSAGE_KEYS[i]) return null;
    }
    if (value.version !== 1) return null;
    if (typeof value.source !== "string" || !SYNC_SOURCE_RE.test(value.source)) return null;
    if (!Number.isSafeInteger(value.revision) || value.revision <= 0) return null;
    if (value.reason !== "save" && value.reason !== "delete" && value.reason !== "clear" && value.reason !== "import") {
      return null;
    }
    if (!Number.isSafeInteger(value.count) || value.count < 0 || value.count > MAX_SYNC_COUNT) return null;
    return { version: 1, source: value.source, revision: value.revision, reason: value.reason, count: value.count };
  }

  function createSearchSync(onRemoteChange, sourceOverride) {
    var ownSource = sourceOverride && SYNC_SOURCE_RE.test(sourceOverride) ? sourceOverride : searchSyncSourceId();
    var channel = null;
    try {
      if (typeof BroadcastChannel === "function") channel = new BroadcastChannel(SEARCH_SYNC_CHANNEL);
    } catch (err) {
      channel = null;
    }
    var useStorage = !channel && typeof window !== "undefined" && window.localStorage;
    var lastRevisionBySource = new Map();
    var closed = false;

    var receive = function (raw) {
      if (closed) return;
      var message = parseSearchSyncMessage(raw);
      if (!message || message.source === ownSource) return;
      var previous = lastRevisionBySource.get(message.source) || 0;
      if (message.revision <= previous) return;
      /* Delete-then-set keeps the Map in least-recently-updated order, so
         the first key is the one to evict; each source is tracked once. */
      lastRevisionBySource.delete(message.source);
      lastRevisionBySource.set(message.source, message.revision);
      while (lastRevisionBySource.size > MAX_TRACKED_SOURCES) {
        lastRevisionBySource.delete(lastRevisionBySource.keys().next().value);
      }
      try {
        onRemoteChange({ revision: message.revision, reason: message.reason, count: message.count });
      } catch (err) { /* a subscriber cannot poison the transport */ }
    };

    var onMessage = function (event) { receive(event && event.data); };
    var onStorage = function (event) {
      if (!event || event.key !== SEARCH_SYNC_STORAGE_KEY || !event.newValue) return;
      if (event.newValue.length > MAX_SYNC_MESSAGE_LENGTH) return;
      try {
        receive(JSON.parse(event.newValue));
      } catch (err) { /* ignore malformed fallback metadata */ }
    };

    if (channel && channel.addEventListener) channel.addEventListener("message", onMessage);
    if (useStorage && window.addEventListener) window.addEventListener("storage", onStorage);

    return {
      source: ownSource,
      publish: function (change) {
        if (closed) return;
        var message = parseSearchSyncMessage({
          version: 1,
          source: ownSource,
          revision: change.revision,
          reason: change.reason,
          count: change.count,
        });
        if (!message) return;
        if (channel) {
          try { channel.postMessage(message); } catch (err) { /* best effort */ }
        } else if (useStorage) {
          try {
            var text = JSON.stringify(message);
            if (text.length <= MAX_SYNC_MESSAGE_LENGTH) window.localStorage.setItem(SEARCH_SYNC_STORAGE_KEY, text);
          } catch (err) { /* best effort */ }
        }
      },
      close: function () {
        closed = true;
        try {
          if (channel) {
            if (channel.removeEventListener) channel.removeEventListener("message", onMessage);
            channel.close();
          }
        } catch (err) { /* best effort */ }
        try {
          if (useStorage && window.removeEventListener) window.removeEventListener("storage", onStorage);
        } catch (err) { /* best effort */ }
      },
    };
  }

  function ensureSearchSync(onRemoteChange) {
    if (!searchSyncState) {
      searchSyncState = createSearchSync(onRemoteChange);
    }
    return searchSyncState;
  }

  function publishSearchChange(reason, count, notify) {
    searchChangeRevision += 1;
    var change = {
      revision: searchChangeRevision,
      reason: reason,
      count: Math.max(0, Math.min(SAVED_SEARCH_CAP, Math.trunc(count))),
    };
    try {
      ensureSearchSync(function () {}).publish(change);
    } catch (err) { /* local commit already verified; sync is best effort */ }
    if (notify) {
      try { notify(change); } catch (err) { /* never fail the commit */ }
    }
    return change;
  }

  var savedSearches = {
    cap: SAVED_SEARCH_CAP,
    maxLabelLength: MAX_SEARCH_LABEL_LEN,
    maxQueryLength: MAX_SEARCH_QUERY_LEN,
    maxIdLength: MAX_SEARCH_ID_LEN,
    scanLimit: SEARCH_SCAN_LIMIT,
    futureSkewMs: MAX_SEARCH_FUTURE_MS,
    maxSequence: MAX_SEARCH_SEQ,
    syncChannel: SEARCH_SYNC_CHANNEL,
    syncStorageKey: SEARCH_SYNC_STORAGE_KEY,
    validateInput: validateSearchInput,
    normalizeLabel: normalizeSearchLabel,
    sanitizeId: sanitizeSearchId,
    reviveStored: reviveStoredSearch,
    sortNewestFirst: sortSearchesNewestFirst,
    publicRows: publicSearchRows,
    parseSyncMessage: parseSearchSyncMessage,
    createSync: createSearchSync,
    safeImportedTimestamp: safeImportedTimestamp,
    /* Create (or upsert-by-label) a saved search; null when rejected. */
    save: async function (input) {
      var valid = validateSearchInput(input);
      if (!valid) return null;
      var db = await openSearchDb();
      if (!db) return null;
      try {
        var existing = await getSearchRows(db);
        if (!existing || existing.truncated) return null;
        var norm = normalizeSearchLabel(valid.label);
        var prior = null;
        var ordered = sortSearchesNewestFirst(existing.rows);
        for (var i = 0; i < ordered.length; i++) {
          if (normalizeSearchLabel(ordered[i].label) === norm) {
            prior = ordered[i];
            break;
          }
        }
        var usedIds = new Set();
        for (var j = 0; j < existing.entries.length; j++) {
          var entryId = sanitizeSearchId(existing.entries[j].key);
          if (entryId) usedIds.add(entryId);
        }
        var record = {
          id: prior ? prior.id : uniqueSearchId(usedIds),
          label: valid.label,
          query: valid.query,
          mode: valid.mode,
          createdAt: Date.now(),
          seq: nextSearchSeq(existing.rows),
        };
        var tx = db.transaction(SEARCH_STORE, "readwrite");
        tx.objectStore(SEARCH_STORE).put(record);
        if (!await searchTxDone(tx)) return null;
        if (!await pruneSearches(db)) return null;
        var readback = await getStoredSearchRow(db, record.id);
        if (!readback || !sameStoredSearch(readback, record)) return null;
        publishSearchChange("save", 1, savedSearches.onchange);
        return toPublicSearch(readback);
      } catch (err) {
        return null;
      }
    },
    /* Newest-first public rows; [] when unavailable. */
    list: async function () {
      var db = await openSearchDb();
      if (!db) return [];
      try {
        var read = await getSearchRows(db);
        return read ? publicSearchRows(read) : [];
      } catch (err) {
        return [];
      }
    },
    /* Delete one row by id, verified gone. */
    remove: async function (id) {
      var safeId = sanitizeSearchId(id);
      if (!safeId || safeId !== id) return false;
      var db = await openSearchDb();
      if (!db) return false;
      try {
        var existed = await hasSearchRow(db, safeId);
        var tx = db.transaction(SEARCH_STORE, "readwrite");
        tx.objectStore(SEARCH_STORE).delete(safeId);
        if (!await searchTxDone(tx)) return false;
        if (await hasSearchRow(db, safeId)) return false;
        if (existed) publishSearchChange("delete", 1, savedSearches.onchange);
        return true;
      } catch (err) {
        return false;
      }
    },
    /* Wipe every row, verified empty. */
    clear: async function () {
      var db = await openSearchDb();
      if (!db) return false;
      try {
        var tx = db.transaction(SEARCH_STORE, "readwrite");
        tx.objectStore(SEARCH_STORE).clear();
        if (!await searchTxDone(tx)) return false;
        var readback = await getSearchRows(db);
        if (!readback || readback.physicalCount !== 0) return false;
        publishSearchChange("clear", 0, savedSearches.onchange);
        return true;
      } catch (err) {
        return false;
      }
    },
    exportAll: async function () {
      var snapshot = { kind: "onyx-saved-searches", version: 1, exportedAt: new Date().toISOString(), searches: [] };
      var db = await openSearchDb();
      if (!db) return snapshot;
      try {
        var read = await getSearchRows(db);
        snapshot.searches = read ? publicSearchRows(read) : [];
        return snapshot;
      } catch (err) {
        return snapshot;
      }
    },
    /* Validate untrusted JSON into an importable snapshot (allowlist). */
    parseExport: function (raw) {
      if (!isSearchRecord(raw) || raw.kind !== "onyx-saved-searches" || raw.version !== 1 || !Array.isArray(raw.searches)) {
        return null;
      }
      var list = raw.searches.slice(0, SEARCH_SCAN_LIMIT);
      var searches = [];
      for (var i = 0; i < list.length; i++) {
        var entry = list[i];
        if (!isSearchRecord(entry)) continue;
        var input = validateSearchInput(entry);
        if (!input) continue;
        searches.push({
          id: sanitizeSearchId(entry.id) || genSearchId(),
          label: input.label,
          query: input.query,
          mode: input.mode,
          createdAt: safeImportedTimestamp(entry.createdAt),
        });
        if (searches.length >= SAVED_SEARCH_CAP) break;
      }
      return {
        kind: "onyx-saved-searches",
        version: 1,
        exportedAt: new Date(safeImportedTimestamp(raw.exportedAt)).toISOString(),
        searches: searches,
      };
    },
    /* Merge a validated snapshot: dedupe by label (stable re-import),
       keep incoming ids only when unclaimed, preserve createdAt, prune,
       and count readback-verified writes. */
    importRows: async function (snapshot) {
      var parsed = savedSearches.parseExport(snapshot);
      if (!parsed || parsed.searches.length === 0) return { imported: 0 };
      var db = await openSearchDb();
      if (!db) return { imported: 0 };
      try {
        var existing = await getSearchRows(db);
        if (!existing || existing.truncated) return { imported: 0 };
        var byLabel = {};
        var usedIds = new Set();
        for (var i = 0; i < existing.entries.length; i++) {
          var entryId = sanitizeSearchId(existing.entries[i].key);
          if (entryId) usedIds.add(entryId);
        }
        var ordered = sortSearchesNewestFirst(existing.rows);
        for (var j = 0; j < ordered.length; j++) {
          var key = normalizeSearchLabel(ordered[j].label);
          if (!byLabel[key]) byLabel[key] = ordered[j];
        }
        var bounded = [];
        var incomingLabels = {};
        for (var k = 0; k < parsed.searches.length; k++) {
          if (bounded.length >= SAVED_SEARCH_CAP) break;
          var candidate = validateSearchInput(parsed.searches[k]);
          if (!candidate) continue;
          var norm = normalizeSearchLabel(candidate.label);
          if (incomingLabels[norm]) continue;
          incomingLabels[norm] = true;
          bounded.push({
            id: sanitizeSearchId(parsed.searches[k].id) || genSearchId(),
            label: candidate.label,
            query: candidate.query,
            mode: candidate.mode,
            createdAt: safeImportedTimestamp(parsed.searches[k].createdAt),
          });
        }
        var tx = db.transaction(SEARCH_STORE, "readwrite");
        var store = tx.objectStore(SEARCH_STORE);
        var records = [];
        var priorRows = existing.rows.slice();
        for (var m = 0; m < bounded.length; m++) {
          var entry = bounded[m];
          var entryNorm = normalizeSearchLabel(entry.label);
          var prior = byLabel[entryNorm] || null;
          var id = prior ? prior.id : entry.id;
          if (!prior && usedIds.has(id)) id = uniqueSearchId(usedIds);
          usedIds.add(id);
          var record = {
            id: id,
            label: entry.label,
            query: entry.query,
            mode: entry.mode,
            createdAt: entry.createdAt,
            seq: nextSearchSeq(priorRows.concat(records)),
          };
          byLabel[entryNorm] = record;
          store.put(record);
          records.push(record);
        }
        if (!await searchTxDone(tx)) return { imported: 0 };
        if (!await pruneSearches(db)) return { imported: 0 };
        var imported = 0;
        for (var n = 0; n < records.length; n++) {
          var readback = await getStoredSearchRow(db, records[n].id);
          if (readback && sameStoredSearch(readback, records[n])) imported += 1;
        }
        if (imported > 0) publishSearchChange("import", imported, savedSearches.onchange);
        return { imported: imported };
      } catch (err) {
        return { imported: 0 };
      }
    },
    onchange: null,
  };

  /* Session-reclaim banner timers, mirroring the oracle's
     `SESSION_RECLAIM_CONFIRM_MS` (2000) and `SESSION_RECLAIM_DISMISS_MS`
     (3000). Elm owns the phase machine; this only fires the stage back
     through `reclaimTimerFired`. A terminal FAIL or a fresh attempt
     clears both via `reclaimTimersClear`. */
  var RECLAIM_CONFIRM_MS = 2000;
  var RECLAIM_DISMISS_MS = 3000;

  function createReclaimTimers(app) {
    var timers = { confirm: null, dismiss: null };
    function clearReclaim(which) {
      if (timers[which] !== null) { clearTimeout(timers[which]); timers[which] = null; }
    }
    return {
      start: function (stage) {
        if (stage !== "confirm" && stage !== "dismiss") return;
        clearReclaim(stage);
        var delay = stage === "confirm" ? RECLAIM_CONFIRM_MS : RECLAIM_DISMISS_MS;
        timers[stage] = setTimeout(function () {
          timers[stage] = null;
          try { app.ports.reclaimTimerFired.send({ stage: stage }); } catch (err) { /* port gone */ }
        }, delay);
      },
      clear: function () { clearReclaim("confirm"); clearReclaim("dismiss"); }
    };
  }

  /* Clipboard write with the legacy textarea fallback, mirroring
     writeClipboardText: modern API first, then an attached readonly
     textarea for older webviews (focus/selection restored); empty
     text reports false with no DOM touch. */
  function legacyCopyText(text) {
    if (typeof document === "undefined" || !document.body) return false;
    var execCommand = document.execCommand;
    if (typeof execCommand !== "function") return false;
    var active = (typeof document.activeElement !== "undefined" && document.activeElement instanceof HTMLElement)
      ? document.activeElement
      : null;
    var selection = (typeof window !== "undefined" && typeof window.getSelection === "function")
      ? window.getSelection()
      : null;
    var ranges = [];
    if (selection) {
      for (var i = 0; i < selection.rangeCount; i += 1) {
        try { ranges.push(selection.getRangeAt(i).cloneRange()); } catch (err) { /* skip */ }
      }
    }
    var textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.readOnly = true;
    textarea.tabIndex = -1;
    textarea.setAttribute("aria-hidden", "true");
    textarea.style.position = "fixed";
    textarea.style.inset = "0 auto auto -9999px";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    var copied;
    try {
      textarea.focus({ preventScroll: true });
      textarea.select();
      try { textarea.setSelectionRange(0, textarea.value.length); } catch (err) { /* older webview */ }
      copied = execCommand.call(document, "copy") === true;
    } catch (err) {
      copied = false;
    } finally {
      textarea.remove();
      if (selection) {
        try {
          selection.removeAllRanges();
          for (var j = 0; j < ranges.length; j += 1) selection.addRange(ranges[j]);
        } catch (err) { /* copy truth stands without restored ranges */ }
      }
      if (active && active.isConnected) {
        try { active.focus({ preventScroll: true }); } catch (err) { /* best-effort */ }
      }
    }
    return copied;
  }

  /* Voice engine lifecycle feed (mirroring useCadenceMedia
     onCallState plus the AppShell idle-outcome effect). The engine
     (WebRTC legs, WASM codecs) stays in JS; Elm owns validation and
     the hub fold. Events carry shell-owned evidence the Elm side
     cannot see (joinFailed / rejoinPending); snapshots carry the
     derived outcome. nowMs is a parameter so smokes can pin the
     clock; live calls pass Date.now(). */
  var VOICE_CALL_STATES = { idle: true, ringing_in: true, ringing_out: true, in_call: true };

  function voiceFeedBlank() {
    return { channel: null, startedAt: null, sawEstablished: false };
  }

  /* event: {state, nick, channel, joinFailed, rejoinPending}.
     Returns {snapshot, feed}, or null when the state is unplaceable
     (Elm drops it the same way). A null channel never wipes the last
     known one; startedAt is stamped on first in_call sighting (the
     engine only reports post-join states — the store's pre-capture
     provisional publish has no engine callback). */
  function voiceFeedNext(feed, event, nowMs) {
    var ev = event || {};
    if (!VOICE_CALL_STATES[ev.state]) return null;
    var now = (typeof nowMs === "number" && isFinite(nowMs) && nowMs >= 0) ? nowMs : Date.now();
    if (ev.state === "idle") {
      var outcome = null;
      if (ev.joinFailed) outcome = "failed";
      else if (ev.rejoinPending) outcome = "dropped";
      else if (feed.sawEstablished) outcome = "ended";
      return {
        snapshot: { state: "idle", nick: "", channel: null, startedAt: null, outcome: outcome },
        feed: voiceFeedBlank()
      };
    }
    var channel = (typeof ev.channel === "string" && ev.channel) ? ev.channel : feed.channel;
    var startedAt = feed.startedAt;
    if (ev.state === "in_call") {
      if (startedAt === null) startedAt = now;
    } else {
      startedAt = null;
    }
    return {
      snapshot: {
        state: ev.state,
        nick: (typeof ev.nick === "string") ? ev.nick : "",
        channel: channel,
        startedAt: startedAt,
        outcome: null
      },
      feed: {
        channel: channel,
        startedAt: startedAt,
        sawEstablished: feed.sawEstablished || (ev.state === "in_call" && startedAt !== null)
      }
    };
  }

  /* Subscribe the host engine (when the integration provides one) and
     push snapshots into Elm. Without an engine the hub honestly rests
     idle — never a fabricated call. Integration point:
     window.OnyxVoiceEngine.subscribe(pushEvent). */
  function mountVoiceFeedPush(app) {
    var feed = voiceFeedBlank();
    return function push(event) {
      var step = voiceFeedNext(feed, event, Date.now());
      if (!step) return;
      feed = step.feed;
      try {
        if (app.ports.voiceCallHub) app.ports.voiceCallHub.send(step.snapshot);
      } catch (err) { /* port gone */ }
    };
  }

  function mountVoiceFeed(app) {
    var push = mountVoiceFeedPush(app);
    var hook = (typeof window !== "undefined") ? window.OnyxVoiceEngine : undefined;
    if (hook && typeof hook.subscribe === "function") {
      try { hook.subscribe(push); } catch (err) { /* engine subscribe failed; hub rests idle */ }
    }
    return push;
  }

  function copyTextToClipboard(text) {
    if (!text) return Promise.resolve(false);
    var writeText = null;
    if (typeof navigator !== "undefined") {
      try {
        writeText = (navigator.clipboard && typeof navigator.clipboard.writeText === "function")
          ? navigator.clipboard.writeText.bind(navigator.clipboard)
          : null;
      } catch (err) {
        writeText = null;
      }
    }
    if (writeText) {
      return Promise.resolve()
        .then(function () { return writeText(text); })
        .then(function () { return true; })
        .catch(function () { return legacyCopyText(text); });
    }
    return Promise.resolve(legacyCopyText(text));
  }

  /* PING keepalive, mirroring client.ts: 25s idle fires the
     Elm-side probe (which also arms the 15s pong timeout in the same
     tick); any PONG observed by Elm re-arms the cycle. A dead peer
     closes the socket (4001) instead of lingering. Timers are owned
     here; policy (which lines count) stays in Elm. */
  var PING_IDLE_MS = 25000;
  var PONG_TIMEOUT_MS = 15000;

  function createPingKeepalive(app, sock, delays) {
    var idleMs = (delays && delays.idleMs) || PING_IDLE_MS;
    var timeoutMs = (delays && delays.timeoutMs) || PONG_TIMEOUT_MS;
    var pingTimer = null;
    var pongTimer = null;
    function clearPing() {
      if (pingTimer !== null) { clearTimeout(pingTimer); pingTimer = null; }
      clearPong();
    }
    function clearPong() {
      if (pongTimer !== null) { clearTimeout(pongTimer); pongTimer = null; }
    }
    function schedule() {
      clearPing();
      pingTimer = setTimeout(function () {
        pingTimer = null;
        try { app.ports.pingDue.send(null); } catch (err) {}
        pongTimer = setTimeout(function () {
          pongTimer = null;
          try { sock.close(4001, "Ping timeout"); } catch (err) {}
        }, timeoutMs);
      }, idleMs);
    }
    function observed() {
      clearPong();
      schedule();
    }
    function clear() {
      clearPing();
    }
    return { schedule: schedule, observed: observed, clear: clear };
  }

  /* Node probing — mirrors `src/app/nodes.ts` (`pingNode` /
     `probeNodes` / `selectBestNode`): time a bodyless HTTPS HEAD
     against each node's web tier (NOT the IRC socket, which would
     trip flood protection), pick the fastest reachable node, fall
     back to a random node when probing is inconclusive. A pin always
     wins and disables probing. Resolves to Infinity on error,
     timeout, or without fetch. */
  var NODES_PROBE_TIMEOUT_MS = 4000;
  var NODES_MAX_CONCURRENCY = 4;

  function boundedProbeTimeout(timeoutMs) {
    return (typeof timeoutMs === "number" && isFinite(timeoutMs) && timeoutMs >= 0)
      ? Math.floor(timeoutMs)
      : NODES_PROBE_TIMEOUT_MS;
  }

  function probeConcurrency(requested, nodeCount) {
    var finite = (typeof requested === "number" && isFinite(requested))
      ? Math.floor(requested)
      : NODES_MAX_CONCURRENCY;
    return Math.min(nodeCount, Math.max(1, finite));
  }

  function pingNode(host, timeoutMs) {
    if (typeof fetch !== "function" || typeof performance === "undefined" || !host) {
      return Promise.resolve(Number.POSITIVE_INFINITY);
    }
    var bounded = boundedProbeTimeout(timeoutMs);
    var controller = (typeof AbortController === "function") ? new AbortController() : null;
    var settled = false;
    function finish(ms) {
      if (settled) return ms;
      settled = true;
      clearTimeout(timer);
      return ms;
    }
    var timer = setTimeout(function () {
      try { if (controller) controller.abort(); } catch (err) { /* already settled */ }
      finish(Number.POSITIVE_INFINITY);
    }, bounded);
    var start = performance.now();
    var options = { method: "HEAD", mode: "no-cors", cache: "no-store" };
    if (controller) options.signal = controller.signal;
    var target = "https://" + host + "/?_lat=" + start;
    return Promise.resolve()
      .then(function () { return fetch(target, options); })
      .then(function () { return finish(performance.now() - start); })
      .catch(function () { return finish(Number.POSITIVE_INFINITY); });
  }

  function probeNodeList(nodes, timeoutMs, maxConcurrency) {
    var list = Array.isArray(nodes) ? nodes.slice() : [];
    var workers = probeConcurrency(maxConcurrency, list.length);
    var results = new Array(list.length);
    var nextIndex = 0;
    function worker() {
      var index = nextIndex++;
      var node = list[index];
      if (!node) return Promise.resolve();
      return pingNode(node.host, timeoutMs).then(function (ms) {
        results[index] = { node: node, ms: ms };
        return worker();
      });
    }
    var pool = [];
    for (var i = 0; i < workers; i += 1) pool.push(worker());
    return Promise.all(pool).then(function () {
      return results.filter(function (r) { return r !== undefined; });
    });
  }

  function pickFastestNode(results) {
    var fastest = null;
    for (var i = 0; i < results.length; i += 1) {
      var result = results[i];
      if (result && isFinite(result.ms) && (!fastest || result.ms < fastest.ms)) {
        fastest = result;
      }
    }
    return fastest ? fastest.node : null;
  }

  function randomNode(nodes) {
    var pool = (Array.isArray(nodes) && nodes.length > 0) ? nodes : [];
    if (pool.length === 0) return null;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function selectBestNode(nodes, options) {
    var opts = options || {};
    var pin = opts.pin;
    if (typeof pin === "string" && pin.trim() !== "") {
      var trimmed = pin.trim();
      var known = (nodes || []).filter(function (n) { return n && n.wss === trimmed; })[0];
      return Promise.resolve(known || { id: "env", host: "custom", wss: trimmed });
    }
    return probeNodeList(nodes, opts.timeoutMs, opts.maxConcurrency).then(function (results) {
      return pickFastestNode(results) || randomNode(nodes);
    });
  }

  /* Upload + link-preview bridge — mirrors `src/lib/upload/upload.ts`
     (multipart POST of the `file` field, bounded response) and the
     fetch half of `src/lib/preview/linkPreview.ts` (same-origin
     `/linkpreview` endpoint only). File bytes never cross into Elm:
     the picker holds them keyed by upload key; Elm validates caps
     off the reported meta and parses response bodies with
     `Upload.parseUploadResponse`. Elm gates preview targets with
     `isPreviewableUrl` first — defense in depth; the same-origin
     endpoint is the real SSRF boundary. */
  var UPLOAD_BRIDGE_MAX_BYTES = 64 * 1024;
  var PREVIEW_TIMEOUT_MS = 10000;
  var UPLOAD_TIMEOUT_MS = 120000;

  function readBoundedBridgeText(response, cap) {
    var rawLength;
    try {
      rawLength = response.headers ? response.headers.get("content-length") : null;
    } catch (err) { rawLength = null; }
    if (rawLength !== null) {
      var length = Number(rawLength);
      if (isFinite(length) && length > cap) {
        return Promise.resolve(null);
      }
    }
    if (response.body && typeof response.body.getReader === "function") {
      var reader = response.body.getReader();
      var chunks = [];
      var total = 0;
      var readChunk = function () {
        return reader.read().then(function (step) {
          if (step.done) {
            var merged = new Uint8Array(total);
            var offset = 0;
            for (var i = 0; i < chunks.length; i++) {
              merged.set(chunks[i], offset);
              offset += chunks[i].byteLength;
            }
            return new TextDecoder("utf-8").decode(merged);
          }
          var value = step.value;
          total += value ? value.byteLength : 0;
          if (total > cap) {
            try { reader.cancel(); } catch (err) { /* ignore */ }
            return null;
          }
          if (value && value.byteLength) chunks.push(value);
          return readChunk();
        });
      };
      return readChunk().catch(function () { return null; });
    }
    return Promise.resolve()
      .then(function () { return response.text(); })
      .then(function (text) {
        var body = typeof text === "string" ? text : "";
        if (body.length > cap) return null;
        return body;
      })
      .catch(function () { return null; });
  }

  /* XHR upload with progress events — mirrors `uploadWithXhr` in
     `src/lib/upload/upload.ts` (used when `onProgress` is set): the
     percent math matches `progressFromEvent` (null while the total is
     unknown), and the bounded response parse is shared with the fetch
     path. Falls back to `uploadSendFile` where XHR is unavailable. */
  function uploadSendXhr(file, endpoint, fieldName, onProgress) {
    return new Promise(function (resolve) {
      var base = (typeof location !== "undefined" && location.origin) ? location.origin : null;
      if (!file || !previewEndpointAllowed(endpoint, base)) {
        resolve({ ok: false, status: 0, body: "", contentType: null });
        return;
      }
      var xhr = new XMLHttpRequest();
      var form = new FormData();
      form.append(fieldName || "file", file);
      xhr.open("POST", endpoint);
      if (xhr.upload && typeof onProgress === "function") {
        xhr.upload.onprogress = function (event) {
          var total = (event && event.lengthComputable) ? event.total : null;
          onProgress({
            loaded: (event && event.loaded) || 0,
            total: total,
            percent: (total && total > 0) ? Math.round((event.loaded / total) * 100) : null
          });
        };
      }
      /* A stalled backend must not leave the attachment spinning forever. */
      xhr.timeout = UPLOAD_TIMEOUT_MS;
      xhr.ontimeout = function () { resolve({ ok: false, status: 0, body: "", contentType: null }); };
      xhr.onerror = function () { resolve({ ok: false, status: 0, body: "", contentType: null }); };
      xhr.onabort = function () { resolve({ ok: false, status: 0, body: "", contentType: null }); };
      xhr.onload = function () {
        if (xhr.status < 200 || xhr.status >= 300) {
          resolve({ ok: false, status: xhr.status, body: "", contentType: null });
          return;
        }
        var contentType;
        try { contentType = xhr.getResponseHeader("content-type"); } catch (err) { contentType = null; }
        var text = (typeof xhr.responseText === "string") ? xhr.responseText : "";
        if (text.length > UPLOAD_BRIDGE_MAX_BYTES) {
          resolve({ ok: false, status: xhr.status, body: "", contentType: null });
          return;
        }
        resolve({ ok: true, status: xhr.status, body: text, contentType: contentType });
      };
      xhr.send(form);
    });
  }

  function uploadSendFile(file, endpoint, fieldName, fetchFn) {
    var impl = fetchFn || ((typeof fetch === "function") ? fetch : null);
    var base = (typeof location !== "undefined" && location.origin) ? location.origin : null;
    if (!impl || !file || !previewEndpointAllowed(endpoint, base)) {
      return Promise.resolve({ ok: false, status: 0, body: "", contentType: null });
    }
    var form = new FormData();
    form.append(fieldName || "file", file);
    return Promise.resolve()
      .then(function () { return impl(endpoint, { method: "POST", body: form }); })
      .then(function (response) {
        if (!response || response.status < 200 || response.status >= 300) {
          return { ok: false, status: response ? response.status : 0, body: "", contentType: null };
        }
        var contentType = null;
        try {
          contentType = response.headers ? response.headers.get("content-type") : null;
        } catch (err) { contentType = null; }
        return readBoundedBridgeText(response, UPLOAD_BRIDGE_MAX_BYTES).then(function (body) {
          if (body === null) return { ok: false, status: response.status, body: "", contentType: null };
          return { ok: true, status: response.status, body: body, contentType: contentType };
        });
      })
      .catch(function () { return { ok: false, status: 0, body: "", contentType: null }; });
  }

  function previewEndpointAllowed(endpoint, origin) {
    try {
      var parsed = new URL(endpoint, origin || "http://localhost");
      if (!origin) return parsed.protocol === "http:" || parsed.protocol === "https:";
      return parsed.origin === origin;
    } catch (err) {
      return false;
    }
  }

  function previewGet(endpoint, targetUrl, fetchFn, origin, timeoutMs) {
    var impl = fetchFn || ((typeof fetch === "function") ? fetch : null);
    var base = origin || ((typeof location !== "undefined" && location.origin) ? location.origin : null);
    if (!impl || !previewEndpointAllowed(endpoint, base)) {
      return Promise.resolve({ ok: false, status: 0, body: "" });
    }
    var separator = (endpoint.indexOf("?") >= 0) ? "&" : "?";
    var full = endpoint + separator + "url=" + encodeURIComponent(targetUrl);
    var limit = (typeof timeoutMs === "number" && timeoutMs > 0) ? timeoutMs : PREVIEW_TIMEOUT_MS;
    var controller = (typeof AbortController === "function") ? new AbortController() : null;
    var timer = null;
    /* The preview backend fetches third-party pages; a stall there must
       settle as a failed preview instead of loading forever. The race
       settles even when the fetch implementation ignores the signal. */
    var timedOut = new Promise(function (resolve) {
      timer = setTimeout(function () {
        if (controller) {
          try { controller.abort(); } catch (err) { /* already settled */ }
        }
        resolve({ ok: false, status: 0, body: "" });
      }, limit);
    });
    var init = { headers: { Accept: "application/json" } };
    if (controller) init.signal = controller.signal;
    var request = Promise.resolve()
      .then(function () { return impl(full, init); })
      .then(function (response) {
        if (!response || !response.ok) {
          return { ok: false, status: response ? response.status : 0, body: "" };
        }
        return readBoundedBridgeText(response, UPLOAD_BRIDGE_MAX_BYTES).then(function (body) {
          if (body === null) return { ok: false, status: response.status, body: "" };
          return { ok: true, status: response.status, body: body };
        });
      })
      .catch(function () { return { ok: false, status: 0, body: "" }; });
    return Promise.race([request, timedOut]).then(function (outcome) {
      clearTimeout(timer);
      return outcome;
    });
  }


/* Same-origin public JSON feeds, mirroring fetchPublicJson:
   8s timeout, 256 KiB cap (content-length pre-check plus stream
   accounting), Accept: application/json. Bodies cross as text;
   Elm parses and validates. Results route by caller key. */
var PUBLIC_FEED_MAX_BYTES = 256 * 1024;
var PUBLIC_FEED_TIMEOUT_MS = 8000;
function fetchPublicFeed(url) {
  if (typeof fetch !== "function") return Promise.resolve({ ok: false, status: 0, body: "" });
  if (typeof location !== "undefined" && location.origin && !previewEndpointAllowed(url, location.origin)) {
    return Promise.resolve({ ok: false, status: 0, body: "" });
  }
  var controller = (typeof AbortController === "function") ? new AbortController() : null;
  var timeout = setTimeout(function () {
    try { if (controller) controller.abort(); } catch (err) { /* already settled */ }
  }, PUBLIC_FEED_TIMEOUT_MS);
  var settled = false;
  function finish(outcome) {
    if (settled) return outcome;
    settled = true;
    clearTimeout(timeout);
    return outcome;
  }
  var options = { headers: { Accept: "application/json" } };
  if (controller) options.signal = controller.signal;
  return Promise.resolve()
    .then(function () { return fetch(url, options); })
    .then(function (response) {
      if (!response || !response.ok) return finish({ ok: false, status: response ? response.status : 0, body: "" });
      var rawLength = response.headers ? response.headers.get("content-length") : null;
      if (rawLength !== null) {
        var contentLength = Number(rawLength);
        if (Number.isFinite(contentLength) && contentLength > PUBLIC_FEED_MAX_BYTES) {
          return finish({ ok: false, status: response.status, body: "" });
        }
      }
      if (!response.body || typeof response.body.getReader !== "function") {
        return response.arrayBuffer().then(function (buffer) {
          if (buffer.byteLength > PUBLIC_FEED_MAX_BYTES) return finish({ ok: false, status: response.status, body: "" });
          return finish({ ok: true, status: response.status, body: new TextDecoder().decode(buffer) });
        });
      }
      var reader = response.body.getReader();
      var chunks = [];
      var total = 0;
      function pump() {
        return reader.read().then(function (result) {
          if (result.done) {
            var bytes = new Uint8Array(total);
            var offset = 0;
            for (var i = 0; i < chunks.length; i += 1) {
              bytes.set(chunks[i], offset);
              offset += chunks[i].byteLength;
            }
            return finish({ ok: true, status: response.status, body: new TextDecoder().decode(bytes) });
          }
          if (result.value) {
            total += result.value.byteLength;
            if (total > PUBLIC_FEED_MAX_BYTES) {
              try { if (controller) controller.abort(); } catch (err) { /* already over cap */ }
              try { reader.cancel(); } catch (err) { /* already over cap */ }
              return finish({ ok: false, status: response.status, body: "" });
            }
            chunks.push(result.value);
          }
          return pump();
        });
      }
      return pump();
    })
    .then(function (outcome) { return finish(outcome); })
    .catch(function () { return finish({ ok: false, status: 0, body: "" }); });
}
  function wire(app, options) {
    var runtime = options && options.runtime ? options.runtime : null;
    var privateRuntimeRequired = !!(options && options.requirePrivateRuntime === true);
    if (privateRuntimeRequired) {
      var requiredRuntimeMethods = ["ownerSnapshot", "isPrivateRuntimeActive", "connect", "sendLine", "sendBinary", "dispatchDomain", "flushOutgoing", "vaultPut", "vaultGet", "vaultGetAround", "vaultSearch", "vaultClear", "openDmFromCurrentPeer", "captureSaslContext", "sendSaslPayload", "issueCredentialBundle", "requestPrivatePassword", "requestPrivateAccountForm", "requestPrivateScheduledMessage", "reportClientSafetyState", "settleNotificationNavigation"];
      if (!runtime || requiredRuntimeMethods.some(function (name) { return typeof runtime[name] !== "function"; })) return false;
      if (typeof runtime.subscribeSessionTokenSaslStatus !== "function") return false;
    }
    var sasl = createSaslHolder();
    var socket = { send: function () {}, close: function () {}, isOpen: function () { return false; } };
    var keepalive = null;
    var captureIntents = Object.create(null);

    function safeRetentionScope(scope) {
      if (!scope || (scope.kind !== "live" && scope.kind !== "cached")) {
        return { kind: "unknown", policyRevision: null, lastSyncMs: null };
      }
      var revision = typeof scope.policyRevision === "string" && scope.policyRevision.length <= 2048
        && !/[\u0000-\u001f\u007f]/.test(scope.policyRevision) ? scope.policyRevision : null;
      var synced = Number.isSafeInteger(scope.lastSyncMs) && scope.lastSyncMs >= 0 ? scope.lastSyncMs : null;
      if (revision === null || synced === null) return { kind: "unknown", policyRevision: null, lastSyncMs: null };
      return { kind: scope.kind, policyRevision: revision, lastSyncMs: synced };
    }

    function historyRequestStamp(req) {
      return {
        ownerRef: req && typeof req.ownerRef === "string" ? req.ownerRef : null,
        accountGeneration: req && Number.isSafeInteger(req.accountGeneration) ? req.accountGeneration : null,
        connectionGeneration: req && Number.isSafeInteger(req.connectionGeneration) ? req.connectionGeneration : null
      };
    }

    function safeRetentionScopes(scopes) {
      if (!Array.isArray(scopes)) return [{ conversationId: "", scope: safeRetentionScope(null) }];
      if (scopes.length > 2048) return [{ conversationId: "", scope: safeRetentionScope(null) }];
      if (scopes.some(function (entry) { return !entry || typeof entry.conversationId !== "string" || entry.conversationId.length === 0 || entry.conversationId.length > 512; })) {
        return [{ conversationId: "", scope: safeRetentionScope(null) }];
      }
      return scopes.map(function (entry) {
        return { conversationId: entry.conversationId, scope: safeRetentionScope(entry.scope) };
      });
    }

    /* Media permission must be requested inside the trusted DOM gesture.
       Waiting for an Elm port round trip loses transient user activation.
       The result sent back to Elm contains only opaque refs and safe status. */
    if (global.document && typeof global.document.addEventListener === "function"
      && runtime && typeof runtime.createCaptureIntentRef === "function"
      && typeof runtime.prepareCaptureFromGesture === "function") {
      var captureClick = function (event) {
        if (!event || event.isTrusted !== true) return;
        var target = event.target;
        var control = target && typeof target.closest === "function"
          ? target.closest("[data-onyx-media-capture][data-onyx-media-conversation]") : null;
        if (!control) return;
        var kind = control.getAttribute("data-onyx-media-capture");
        var conversationId = control.getAttribute("data-onyx-media-conversation");
        var callRef = control.getAttribute("data-onyx-media-call-ref");
        if (["voice", "video", "camera-preview", "screen", "soundcheck", "input-switch", "webrtc-voice", "webrtc-video"].indexOf(kind) < 0
          || !conversationId || conversationId.length > 512) return;
        if (kind === "soundcheck" && conversationId !== "soundcheck") return;
        if (kind === "input-switch" && conversationId.length > 512) return;
        if ((kind === "input-switch" || kind === "screen") && (typeof callRef !== "string" || !/^[A-Za-z0-9_-]{22,128}$/.test(callRef))) return;
        var hasDeviceRef = typeof control.hasAttribute === "function" && control.hasAttribute("data-onyx-media-device-ref");
        var deviceRef = hasDeviceRef ? control.getAttribute("data-onyx-media-device-ref") : undefined;
        if (kind === "input-switch" && !hasDeviceRef) return;
        if (hasDeviceRef && deviceRef !== "" && !/^[A-Za-z0-9_-]{22,128}$/.test(deviceRef)) return;
        if (hasDeviceRef && deviceRef === "") deviceRef = null;
        var owner;
        var intentRef;
        try {
          owner = typeof runtime.ownerSnapshot === "function" ? runtime.ownerSnapshot() : null;
          intentRef = runtime.createCaptureIntentRef();
        } catch (_error) { return; }
        if (!owner || typeof owner.ownerRef !== "string" || !intentRef) return;
        Object.keys(captureIntents).forEach(function (key) {
          var pending = captureIntents[key];
          if (!pending || pending.ownerRef !== owner.ownerRef || pending.connectionGeneration !== owner.connectionGeneration
            || pending.accountGeneration !== owner.accountGeneration) delete captureIntents[key];
        });
        while (Object.keys(captureIntents).length >= 32) delete captureIntents[Object.keys(captureIntents)[0]];
        captureIntents[intentRef] = { kind: kind, conversationId: conversationId, ownerRef: owner.ownerRef,
          connectionGeneration: owner.connectionGeneration, accountGeneration: owner.accountGeneration,
          ...(callRef === null ? {} : { callRef: callRef }),
          ...(deviceRef === undefined ? {} : { deviceRef: deviceRef }) };
        try {
          var captureKind = kind === "video" || kind === "camera-preview" || kind === "webrtc-video" ? "camera"
            : kind === "screen" ? "screen" : "voice";
          var purpose = kind === "camera-preview" ? "local-preview"
            : kind === "soundcheck" ? "soundcheck"
            : kind === "webrtc-voice" || kind === "webrtc-video" ? "webrtc-call" : "cadence-call";
          var captureRequest = { intentRef: intentRef, owner: owner, conversationId: conversationId, kind: captureKind, purpose: purpose };
          if (callRef !== null) captureRequest.callRef = callRef;
          if (deviceRef !== undefined) captureRequest.deviceRef = deviceRef;
          var readiness = runtime.prepareCaptureFromGesture(captureRequest);
          /* The runtime normally reports synchronously through the observer.
             Keep early call/owner failures visible even when no observer event
             was emitted, and retain compatibility with simpler adapters. */
          if (readiness && captureIntents[intentRef]
            && (readiness.available !== true || typeof runtime.subscribeCapturePrepared !== "function")) {
            delete captureIntents[intentRef];
            if (app.ports.runtimeCapturePrepared) app.ports.runtimeCapturePrepared.send({
              ownerRef: owner.ownerRef, connectionGeneration: owner.connectionGeneration,
              accountGeneration: owner.accountGeneration, conversationId: conversationId,
              captureRef: intentRef, kind: kind, available: readiness.available === true,
              ...(callRef === null ? {} : { callRef: callRef }),
              reason: typeof readiness.reason === "string" ? readiness.reason : null,
              ...(deviceRef === undefined ? {} : { deviceRef: deviceRef })
            });
          }
        } catch (_error) {
          delete captureIntents[intentRef];
        }
      };
      global.document.addEventListener("click", captureClick, true);
      if (typeof runtime.subscribeCapturePrepared === "function") {
        runtime.subscribeCapturePrepared(function (prepared) {
          if (!prepared || typeof prepared.intentRef !== "string") return;
          var intent = captureIntents[prepared.intentRef];
          if (!intent || intent.ownerRef !== prepared.ownerRef || intent.conversationId !== prepared.conversationId) return;
          if (Object.prototype.hasOwnProperty.call(intent, "callRef") && prepared.callRef !== intent.callRef) { delete captureIntents[prepared.intentRef]; return; }
          delete captureIntents[prepared.intentRef];
          if (app.ports.runtimeCapturePrepared) app.ports.runtimeCapturePrepared.send({
            ownerRef: prepared.ownerRef, connectionGeneration: intent.connectionGeneration,
            accountGeneration: intent.accountGeneration, conversationId: prepared.conversationId,
            captureRef: prepared.captureRef, kind: intent.kind, available: prepared.available === true,
            ...(Object.prototype.hasOwnProperty.call(intent, "callRef") ? { callRef: intent.callRef } : {}),
            reason: typeof prepared.reason === "string" ? prepared.reason : null,
            ...(Object.prototype.hasOwnProperty.call(intent, "deviceRef") ? { deviceRef: intent.deviceRef } : {})
          });
        });
      }
    }

    /* These actions call browser APIs which require transient activation. Keep
       their start on the trusted click stack, and return only bounded status. */
    if (global.document && typeof global.document.addEventListener === "function" && runtime) {
      var mediaGestureClick = function (event) {
        if (!event || event.isTrusted !== true) return;
        var target = event.target;
        var control = target && typeof target.closest === "function"
          ? target.closest("[data-onyx-media-gesture]") : null;
        if (!control) return;
        var gesture = control.getAttribute("data-onyx-media-gesture");
        var conversationId = control.getAttribute("data-onyx-media-conversation");
        var callRef = control.getAttribute("data-onyx-media-call-ref");
        if (["caption-prepare", "audio-recover", "output-select"].indexOf(gesture) < 0
          || conversationId === null || callRef === null || conversationId.length > 512) return;
        var noCallScope = conversationId === "" && callRef === "";
        if (gesture === "output-select" ? (!noCallScope && !/^[A-Za-z0-9_-]{22,128}$/.test(callRef))
          : (!conversationId || !/^[A-Za-z0-9_-]{22,128}$/.test(callRef))) return;
        var owner;
        try { owner = typeof runtime.ownerSnapshot === "function" ? runtime.ownerSnapshot() : null; } catch (_error) { return; }
        if (!owner || typeof owner.ownerRef !== "string") return;
        var operation;
        try {
          if (gesture === "caption-prepare") {
            var language = control.getAttribute("data-onyx-media-language");
            if (!language || !/^[A-Za-z0-9-]{2,64}$/.test(language)
              || typeof runtime.prepareCaptionLanguageFromGesture !== "function") return;
            operation = runtime.prepareCaptionLanguageFromGesture({ owner: owner, conversationId: conversationId, callRef: callRef, language: language });
          } else if (gesture === "audio-recover") {
            if (typeof runtime.recoverAudioFromGesture !== "function") return;
            operation = runtime.recoverAudioFromGesture({ owner: owner, conversationId: conversationId, callRef: callRef });
          } else {
            if (typeof runtime.setMediaOutputFromGesture !== "function"
              || typeof control.hasAttribute !== "function" || !control.hasAttribute("data-onyx-media-device-ref")) return;
            var rawDeviceRef = control.getAttribute("data-onyx-media-device-ref");
            var deviceRef = rawDeviceRef === "" ? null : rawDeviceRef;
            if (deviceRef !== null && !/^[A-Za-z0-9_-]{22,128}$/.test(deviceRef)) return;
            if (typeof control.hasAttribute !== "function" || !control.hasAttribute("data-onyx-media-volume-percent")) return;
            var volumePercent = Number(control.getAttribute("data-onyx-media-volume-percent"));
            if (!Number.isInteger(volumePercent) || volumePercent < 0 || volumePercent > 100) return;
            operation = runtime.setMediaOutputFromGesture({ owner: owner, conversationId: conversationId, callRef: callRef,
              deviceRef: deviceRef, volumePercent: volumePercent });
          }
        } catch (_error) { return; }
        Promise.resolve(operation).then(function (result) {
          if (!result || !app.ports.runtimeMediaGestureResult) return;
          var states = gesture === "caption-prepare" ? ["available", "installed", "unavailable", "failed"]
            : ["idle", "pending", "applied", "deferred", "unknown", "rejected"];
          var state = states.indexOf(result.state) >= 0 ? result.state : "failed";
          var reasons = ["api-unavailable", "language-unavailable", "language-not-prepared", "explicit-consent-required",
            "call-not-active", "membership-unknown", "consent-revoked", "owner-changed", "permission-denied",
            "recognition-failed", "send-blocked", "invalid-selection", "device-ref-expired", "output-selection-unsupported",
            "output-selection-failed", "activation-barrier"];
          app.ports.runtimeMediaGestureResult.send({ ownerRef: owner.ownerRef,
            accountGeneration: owner.accountGeneration, connectionGeneration: owner.connectionGeneration,
            gesture: gesture, conversationId: conversationId, callRef: callRef, state: state,
            reason: reasons.indexOf(result.reason) >= 0 ? result.reason : null });
        }).catch(function () {
          if (app.ports.runtimeMediaGestureResult) app.ports.runtimeMediaGestureResult.send({ ownerRef: owner.ownerRef,
            accountGeneration: owner.accountGeneration, connectionGeneration: owner.connectionGeneration,
            gesture: gesture, conversationId: conversationId, callRef: callRef, state: "failed", reason: null });
        });
      };
      global.document.addEventListener("click", mediaGestureClick, true);
    }

    /* Roadmap domain commands are accepted only by the browser-private
       runtime's explicit dispatcher. The fallback is a typed blocked result;
       it never treats a missing factory as local/server success. */
    if (app.ports.runtimeDraftAutosaveTimerStart && app.ports.runtimeDraftAutosaveTimerFired) {
      var draftAutosaveTimers = Object.create(null);
      if (app.ports.runtimeDraftAutosaveTimerCancel && typeof app.ports.runtimeDraftAutosaveTimerCancel.subscribe === "function") {
        app.ports.runtimeDraftAutosaveTimerCancel.subscribe(function (request) {
          if (!request || typeof request.target !== "string" || !Number.isSafeInteger(request.revision)
            || typeof request.ownerRef !== "string" || !Number.isSafeInteger(request.accountGeneration)
            || !Number.isSafeInteger(request.connectionGeneration)) return;
          var key = request.ownerRef + "\u0000" + request.accountGeneration + "\u0000" + request.connectionGeneration + "\u0000" + request.target;
          var record = draftAutosaveTimers[key];
          /* A queued send clears only the timer for the exact submitted
             revision. A newer edit keeps its own pending autosave. */
          if (record && record.revision === request.revision) {
            clearTimeout(record.timer);
            delete draftAutosaveTimers[key];
          }
        });
      }
      app.ports.runtimeDraftAutosaveTimerStart.subscribe(function (request) {
        if (!request || typeof request.target !== "string" || request.target.length < 1 || request.target.length > 512
          || !Number.isSafeInteger(request.revision) || request.revision < 0
          || typeof request.ownerRef !== "string" || !Number.isSafeInteger(request.accountGeneration)
          || !Number.isSafeInteger(request.connectionGeneration)) return;
        var key = request.ownerRef + "\u0000" + request.accountGeneration + "\u0000" + request.connectionGeneration + "\u0000" + request.target;
        if (draftAutosaveTimers[key]) clearTimeout(draftAutosaveTimers[key].timer);
        var record = { revision: request.revision, ownerRef: request.ownerRef,
          accountGeneration: request.accountGeneration, connectionGeneration: request.connectionGeneration, timer: null };
        record.timer = setTimeout(function () {
          if (draftAutosaveTimers[key] !== record) return;
          delete draftAutosaveTimers[key];
          try { app.ports.runtimeDraftAutosaveTimerFired.send({ target: request.target, revision: record.revision,
            ownerRef: record.ownerRef, accountGeneration: record.accountGeneration,
            connectionGeneration: record.connectionGeneration }); } catch (_error) { /* app retired */ }
        }, Math.max(100, Math.min(2000, Number.isFinite(request.delayMs) ? request.delayMs : 500)));
        draftAutosaveTimers[key] = record;
      });
    }
    if (app.ports.runtimeDomainCommand && typeof app.ports.runtimeDomainCommand.subscribe === "function") {
      app.ports.runtimeDomainCommand.subscribe(function (command) {
        if (!command || command.schemaVersion !== 1 || typeof command.requestId !== "string"
          || typeof command.ownerRef !== "string" || typeof command.domain !== "string"
          || typeof command.action !== "string") return;
        if (!runtime || (typeof runtime.dispatchDomain !== "function" && typeof runtime.dispatchDomainCommand !== "function")) {
          if (app.ports.runtimeDomainResult) app.ports.runtimeDomainResult.send({
            schemaVersion: 1, requestId: command.requestId, ownerRef: command.ownerRef,
            accountGeneration: command.accountGeneration, connectionGeneration: command.connectionGeneration,
            domain: command.domain, action: command.action, status: "blocked", reason: "service-unavailable",
            completionScope: "local", view: null
          });
          return;
        }
        try {
          var deliverDomainResult = function (result) {
            if (!result || result.requestId !== command.requestId || result.ownerRef !== command.ownerRef
              || result.accountGeneration !== command.accountGeneration || result.connectionGeneration !== command.connectionGeneration
              || result.domain !== command.domain || result.action !== command.action) return;
            if (app.ports.runtimeDomainResult) app.ports.runtimeDomainResult.send(result);
          };
          if (typeof runtime.dispatchDomain === "function") {
            Promise.resolve(runtime.dispatchDomain(command)).then(deliverDomainResult, function () {
              deliverDomainResult({ schemaVersion: 1, requestId: command.requestId, ownerRef: command.ownerRef,
                accountGeneration: command.accountGeneration, connectionGeneration: command.connectionGeneration,
                domain: command.domain, action: command.action, status: "failed", reason: "internal-failure",
                completionScope: "local", view: null });
            });
          } else {
            runtime.dispatchDomainCommand(command, deliverDomainResult);
          }
        } catch (_error) {
          if (app.ports.runtimeDomainResult) app.ports.runtimeDomainResult.send({
            schemaVersion: 1, requestId: command.requestId, ownerRef: command.ownerRef,
            accountGeneration: command.accountGeneration, connectionGeneration: command.connectionGeneration,
            domain: command.domain, action: command.action, status: "failed", reason: "internal-failure",
            completionScope: "local", view: null
          });
        }
      });
    }
    if (app.ports.runtimePrivatePasswordRequest && typeof app.ports.runtimePrivatePasswordRequest.subscribe === "function") {
      app.ports.runtimePrivatePasswordRequest.subscribe(function (request) {
        if (!request || ["group-backup-export", "group-backup-import"].indexOf(request.purpose) < 0
          || typeof request.ownerRef !== "string" || !Number.isSafeInteger(request.accountGeneration)
          || !Number.isSafeInteger(request.connectionGeneration) || !runtime
          || typeof runtime.requestPrivatePassword !== "function") return;
        var captured;
        try { captured = runtime.ownerSnapshot(); } catch (_error) { captured = null; }
        if (!captured || captured.ownerRef !== request.ownerRef
          || captured.accountGeneration !== request.accountGeneration
          || captured.connectionGeneration !== request.connectionGeneration) return;
        Promise.resolve().then(function () { return runtime.requestPrivatePassword(request); }).then(function (result) {
          if (!result || typeof result.passwordRef !== "string" || !result.passwordRef
            || result.purpose !== request.purpose || result.ownerRef !== request.ownerRef
            || result.accountGeneration !== request.accountGeneration
            || result.connectionGeneration !== request.connectionGeneration) return;
          var current;
          try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
          if (!current || current.ownerRef !== request.ownerRef
            || current.accountGeneration !== request.accountGeneration
            || current.connectionGeneration !== request.connectionGeneration) return;
          if (app.ports.runtimePrivatePasswordSelected) app.ports.runtimePrivatePasswordSelected.send(result);
        }).catch(function () { /* private form failures are reported by the runtime; never echo input */ });
      });
    }
    if (app.ports.runtimePrivateAccountFormRequest && typeof app.ports.runtimePrivateAccountFormRequest.subscribe === "function") {
      app.ports.runtimePrivateAccountFormRequest.subscribe(function (request) {
        if (!request || typeof request.requestId !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{8,63}$/u.test(request.requestId)
          || ["totp-code", "recovery-password", "recovery-code", "account-email", "account-password", "account-certificate-reset", "account-drop", "password-reset-confirm", "account-register", "account-verify"].indexOf(request.kind) < 0
          || ["totp-confirm", "recovery-generate", "recovery-clear", "recovery-login", "account-email", "account-password", "account-certificate-reset", "account-drop", "password-reset-confirm", "account-register", "account-verify"].indexOf(request.action) < 0
          || typeof request.ownerRef !== "string" || !Number.isSafeInteger(request.accountGeneration)
          || !Number.isSafeInteger(request.connectionGeneration) || !runtime
          || typeof runtime.requestPrivateAccountForm !== "function") return;
        var compatible = (request.action === "totp-confirm" && request.kind === "totp-code")
          || (request.action === "recovery-login" && request.kind === "recovery-code")
          || ((request.action === "recovery-generate" || request.action === "recovery-clear") && request.kind === "recovery-password")
          || request.action === request.kind;
        if (!compatible) return;
        var captured;
        try { captured = runtime.ownerSnapshot(); } catch (_error) { captured = null; }
        if (!captured || captured.ownerRef !== request.ownerRef
          || captured.accountGeneration !== request.accountGeneration
          || captured.connectionGeneration !== request.connectionGeneration) return;
        Promise.resolve().then(function () { return runtime.requestPrivateAccountForm(request); }).then(function (result) {
          if (!result || typeof result.formRef !== "string" || !result.formRef
            || result.requestId !== request.requestId || result.kind !== request.kind
            || result.ownerRef !== request.ownerRef || result.accountGeneration !== request.accountGeneration
            || result.connectionGeneration !== request.connectionGeneration
            || (result.account !== null && typeof result.account !== "string")) return;
          var current;
          try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
          if (!current || current.ownerRef !== request.ownerRef
            || current.accountGeneration !== request.accountGeneration
            || current.connectionGeneration !== request.connectionGeneration) return;
          if (app.ports.runtimePrivateAccountFormReady) app.ports.runtimePrivateAccountFormReady.send({
            requestId: result.requestId, kind: result.kind, action: request.action, formRef: result.formRef,
            account: typeof result.account === "string" ? result.account : null, ownerRef: result.ownerRef,
            accountGeneration: result.accountGeneration, connectionGeneration: result.connectionGeneration
          });
        }).catch(function () { /* cancellation and private input errors never cross this port */ });
      });
    }
    if (app.ports.runtimePrivateScheduledMessageRequest && typeof app.ports.runtimePrivateScheduledMessageRequest.subscribe === "function") {
      app.ports.runtimePrivateScheduledMessageRequest.subscribe(function (request) {
        if (!request || typeof request.requestId !== "string" || !/^scheduled(?:Form|Edit)[0-9]{12}$/u.test(request.requestId)
          || typeof request.operationId !== "string" || !/^[A-Za-z0-9_-]{1,96}$/u.test(request.operationId)
          || ["create", "edit"].indexOf(request.kind) < 0
          || typeof request.ownerRef !== "string" || !request.ownerRef
          || !Number.isSafeInteger(request.accountGeneration) || !Number.isSafeInteger(request.connectionGeneration)
          || typeof request.conversationId !== "string" || !request.conversationId || request.conversationId.length > 256
          || !Number.isSafeInteger(request.initialDueAtMs) || request.initialDueAtMs < Date.now()
          || typeof request.prefillFromComposer !== "boolean"
          || (request.kind === "edit" && request.prefillFromComposer)
          || !runtime || typeof runtime.requestPrivateScheduledMessage !== "function") return;
        var captured;
        try { captured = runtime.ownerSnapshot(); } catch (_error) { captured = null; }
        if (!captured || captured.ownerRef !== request.ownerRef
          || captured.accountGeneration !== request.accountGeneration
          || captured.connectionGeneration !== request.connectionGeneration) return;
        function failed(reason) {
          var current;
          try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
          if (!current || current.ownerRef !== request.ownerRef
            || current.accountGeneration !== request.accountGeneration
            || current.connectionGeneration !== request.connectionGeneration) return;
          if (app.ports.runtimePrivateScheduledMessageFailed) app.ports.runtimePrivateScheduledMessageFailed.send({
            requestId: request.requestId, reason: reason, ownerRef: request.ownerRef,
            accountGeneration: request.accountGeneration, connectionGeneration: request.connectionGeneration
          });
        }
        Promise.resolve().then(function () { return runtime.requestPrivateScheduledMessage(request); }).then(function (result) {
          if (!result) { failed("cancelled"); return; }
          if (result.requestId !== request.requestId || result.operationId !== request.operationId || result.kind !== request.kind
            || typeof result.inputRef !== "string" || !result.inputRef || result.inputRef.length > 128
            || !Number.isSafeInteger(result.dueAtMs) || result.dueAtMs <= Date.now()
            || typeof result.prefilledComposer !== "boolean"
            || (request.kind === "edit" && result.prefilledComposer)
            || result.ownerRef !== request.ownerRef || result.accountGeneration !== request.accountGeneration
            || result.connectionGeneration !== request.connectionGeneration) { failed("unavailable"); return; }
          var current;
          try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
          if (!current || current.ownerRef !== request.ownerRef
            || current.accountGeneration !== request.accountGeneration
            || current.connectionGeneration !== request.connectionGeneration) { failed("stale"); return; }
          if (app.ports.runtimePrivateScheduledMessageReady) app.ports.runtimePrivateScheduledMessageReady.send({
            requestId: result.requestId, operationId: result.operationId, kind: result.kind, inputRef: result.inputRef, dueAtMs: result.dueAtMs,
            prefilledComposer: result.prefilledComposer,
            ownerRef: result.ownerRef, accountGeneration: result.accountGeneration,
            connectionGeneration: result.connectionGeneration
          });
        }).catch(function () { failed("unavailable"); });
      });
    }
    if (runtime && typeof runtime.subscribeSessionTokenSaslStatus === "function") {
      runtime.subscribeSessionTokenSaslStatus(function (event) {
        if (!event || typeof event.requestId !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{8,63}$/u.test(event.requestId)
          || ["accepted", "rejected", "unknown", "aborted"].indexOf(event.status) < 0
          || typeof event.ownerRef !== "string" || !Number.isSafeInteger(event.accountGeneration)
          || !Number.isSafeInteger(event.connectionGeneration)) return;
        var owner;
        try { owner = runtime.ownerSnapshot(); } catch (_error) { owner = null; }
        if (!owner || owner.ownerRef !== event.ownerRef || owner.accountGeneration !== event.accountGeneration
          || owner.connectionGeneration !== event.connectionGeneration) return;
        if (app.ports.runtimeSessionTokenSaslStatus) app.ports.runtimeSessionTokenSaslStatus.send({
          requestId: event.requestId, status: event.status, ownerRef: event.ownerRef,
          accountGeneration: event.accountGeneration, connectionGeneration: event.connectionGeneration
        });
      });
    }
    if (app.ports.runtimeJournalFlush && typeof app.ports.runtimeJournalFlush.subscribe === "function") {
      app.ports.runtimeJournalFlush.subscribe(function (request) {
        if (!request || typeof request.ownerRef !== "string" || !Number.isSafeInteger(request.accountGeneration)
          || !Number.isSafeInteger(request.connectionGeneration) || typeof request.requestId !== "string"
          || !/^[A-Za-z][A-Za-z0-9_-]{8,63}$/u.test(request.requestId)) return;
        var owner;
        try { owner = runtime && typeof runtime.ownerSnapshot === "function" ? runtime.ownerSnapshot() : null; } catch (_error) { owner = null; }
        var sendResult = function (result) {
          if (!app.ports.runtimeDomainResult || !result) return;
          app.ports.runtimeDomainResult.send(result);
        };
        if (!owner || owner.ownerRef !== request.ownerRef || owner.accountGeneration !== request.accountGeneration
          || owner.connectionGeneration !== request.connectionGeneration || !runtime || typeof runtime.flushOutgoing !== "function") {
          sendResult({ schemaVersion: 1, requestId: request.requestId, ownerRef: request.ownerRef,
            accountGeneration: request.accountGeneration, connectionGeneration: request.connectionGeneration,
            domain: "journal", action: "flush", status: "blocked", reason: "owner-changed",
            completionScope: "local", view: null });
          return;
        }
        Promise.resolve(runtime.flushOutgoing({ owner: owner, requestId: request.requestId })).then(sendResult, function () {
          sendResult({ schemaVersion: 1, requestId: request.requestId, ownerRef: request.ownerRef,
            accountGeneration: request.accountGeneration, connectionGeneration: request.connectionGeneration,
            domain: "journal", action: "flush", status: "unknown", reason: "internal-failure",
            completionScope: "transport", view: null });
        });
      });
    }
    if (app.ports.runtimePrivateFilePick && typeof app.ports.runtimePrivateFilePick.subscribe === "function") {
      app.ports.runtimePrivateFilePick.subscribe(function (request) {
        var purpose = request && request.purpose;
        if (["operator-import", "settings-import", "group-backup-import"].indexOf(purpose) < 0
          || !runtime || typeof runtime.selectPrivateFile !== "function") {
          if (app.ports.runtimePrivateFileSelected) app.ports.runtimePrivateFileSelected.send({ purpose: purpose || "", inputRef: "" });
          return;
        }
        Promise.resolve(runtime.selectPrivateFile(purpose)).then(function (inputRef) {
          if (app.ports.runtimePrivateFileSelected) app.ports.runtimePrivateFileSelected.send({ purpose: purpose, inputRef: typeof inputRef === "string" ? inputRef : "" });
        }, function () {
          if (app.ports.runtimePrivateFileSelected) app.ports.runtimePrivateFileSelected.send({ purpose: purpose, inputRef: "" });
        });
      });
    }
    if (app.ports.runtimePrivateOutputPick && typeof app.ports.runtimePrivateOutputPick.subscribe === "function") {
      app.ports.runtimePrivateOutputPick.subscribe(function (request) {
        var purpose = request && request.purpose;
        if (["settings-export", "storage-export", "group-backup-export"].indexOf(purpose) < 0
          || !runtime || typeof runtime.selectPrivateOutput !== "function") {
          if (app.ports.runtimePrivateOutputSelected) app.ports.runtimePrivateOutputSelected.send({ purpose: purpose || "", outputRef: "" });
          return;
        }
        Promise.resolve(runtime.selectPrivateOutput(purpose)).then(function (outputRef) {
          if (app.ports.runtimePrivateOutputSelected) app.ports.runtimePrivateOutputSelected.send({ purpose: purpose, outputRef: typeof outputRef === "string" ? outputRef : "" });
        }, function () {
          if (app.ports.runtimePrivateOutputSelected) app.ports.runtimePrivateOutputSelected.send({ purpose: purpose, outputRef: "" });
        });
      });
    }
    /* Project the durable or volatile send owner's delivery status. */
    if (runtime && typeof runtime.subscribeSendOutcome === "function") {
      try {
        var stopSendOutcome = runtime.subscribeSendOutcome(function (event) {
          if (!event || typeof event.clientIntentId !== "string" || !event.clientIntentId || typeof event.ownerRef !== "string"
            || !Number.isSafeInteger(event.accountGeneration) || !Number.isSafeInteger(event.connectionGeneration)) return;
          var port;
          switch (event.outcome) {
            case "server-accepted": port = app.ports.runtimeSendAccepted; break;
            case "server-rejected": port = app.ports.runtimeSendRejected; break;
            case "admitted-unconfirmed": port = app.ports.runtimeSendUnconfirmed; break;
            default: return;
          }
          if (port) port.send({ clientIntentId: event.clientIntentId, ownerRef: event.ownerRef,
            accountGeneration: event.accountGeneration, connectionGeneration: event.connectionGeneration });
        });
        if (typeof stopSendOutcome === "function" && typeof runtime.onDispose === "function") runtime.onDispose(stopSendOutcome);
      } catch (_error) { /* delivery state stays conservative */ }
    }
    if (runtime && typeof runtime.subscribeDomainObservations === "function" && app.ports.runtimeDomainObservation) {
      try {
        var stopDomainObservations = runtime.subscribeDomainObservations(function (event) {
          if (!event || event.schemaVersion !== 1 || typeof event.sequence !== "number"
            || !Number.isSafeInteger(event.sequence) || !event.ownerRef || !event.domain || !event.view) return;
          app.ports.runtimeDomainObservation.send({ schemaVersion: 1, ownerRef: event.ownerRef,
            accountGeneration: event.accountGeneration, connectionGeneration: event.connectionGeneration,
            domain: event.domain, sequence: event.sequence, view: event.view });
        });
        if (typeof stopDomainObservations === "function") {
          if (typeof runtime.onDispose === "function") runtime.onDispose(stopDomainObservations);
        }
      } catch (_error) { /* service absence is surfaced through explicit command results */ }
    }

    if (app.ports.runtimeClientSafetyState && typeof app.ports.runtimeClientSafetyState.subscribe === "function") {
      app.ports.runtimeClientSafetyState.subscribe(function (state) {
        if (!runtime || typeof runtime.reportClientSafetyState !== "function") return;
        try { runtime.reportClientSafetyState(state); } catch (_error) { /* unknown safety state keeps worker requests denied */ }
      });
    }

    if (app.ports.runtimeNotificationNavigationReceipt && typeof app.ports.runtimeNotificationNavigationReceipt.subscribe === "function") {
      app.ports.runtimeNotificationNavigationReceipt.subscribe(function (receipt) {
        if (!runtime || typeof runtime.settleNotificationNavigation !== "function") return;
        try { runtime.settleNotificationNavigation(receipt); } catch (_error) { /* stale or malformed receipts remain unopened */ }
      });
    }

    /* The scoped runtime owns the v5 vault; nothing here opens the
       retired v3 database (an extra connection would block its upgrade). */

    app.ports.wsConnect.subscribe(function (req) {
      if (keepalive) keepalive.clear();
      /* The private runtime owns the IRC socket. Without it there is no
         connection: the retired direct-WebSocket fallback is gone. */
      if (!runtime || typeof runtime.connect !== "function" || typeof runtime.sendLine !== "function") {
        app.ports.wsClosed.send({ clean: false, reason: "Private client runtime is unavailable; reload after restoring the runtime bundle." });
        return;
      }
      socket = {
        send: function (line) {
          /* Elm's source formatter terminates each IRC line with CRLF.
             The private transport accepts one line without framing; strip
             exactly that final terminator and leave embedded delimiters for
             strict rejection. */
          var normalized = normalizeRuntimeLine(line);
          if (normalized !== null) runtime.sendLine(normalized);
        },
        close: function () { runtime.close(); },
        isOpen: function () { return runtime.isOpen(); }
      };
      runtime.connect(req.url);
      keepalive = createPingKeepalive(app, socket);
      keepalive.schedule();
    });

    /* Node selection (mirrors `selectBestNode` falling through to
       `initialNode`): a pin connects its endpoint with probing
       disabled; otherwise the registry is HEAD-probed and the
       winner's stored resume holdings ride along so SESSION RESUME
       survives node selection. */
    if (app.ports.probeNodes) {
      app.ports.probeNodes.subscribe(function (req) {
        var list = (req && Array.isArray(req.nodes)) ? req.nodes : [];
        selectBestNode(list, {
          pin: req ? req.pin : null,
          timeoutMs: req ? req.timeoutMs : null,
          maxConcurrency: req ? req.maxConcurrency : null
        }).then(function (winner) {
          if (!winner || typeof winner.wss !== "string") return;
          try {
            app.ports.nodesProbed.send({ wss: winner.wss });
          } catch (err) { /* port gone */ }
        });
      });
    }

    if (runtime && app.ports.runtimeForgetCredential && typeof runtime.forgetCredential === "function") {
      app.ports.runtimeForgetCredential.subscribe(function (req) {
        if (req && typeof req.credentialRef === "string") {
          try { runtime.forgetCredential(req.credentialRef); } catch (err) { /* private owner rejects stale references */ }
        }
      });
    }

    if (runtime && app.ports.runtimeIssueCredentialBundle && typeof runtime.issueCredentialBundle === "function") {
      app.ports.runtimeIssueCredentialBundle.subscribe(function () {
        try {
          Promise.resolve(runtime.issueCredentialBundle()).then(function (admission) {
            if (!admission || (admission.kind !== "transport-admitted" && admission.kind !== "blocked" && admission.kind !== "unknown")) return;
          }).catch(function () { /* private owner reports only bounded status */ });
        } catch (_err) { /* private owner reports only bounded status */ }
      });
    }

    if (runtime && app.ports.runtimeSetCredentialRemembered && typeof runtime.setCredentialRemembered === "function") {
      app.ports.runtimeSetCredentialRemembered.subscribe(function (req) {
        if (!req || typeof req.remember !== "boolean") return;
        try { runtime.setCredentialRemembered(req.remember); } catch (err) { /* private owner reports bounded state */ }
      });
    }

    if (runtime && app.ports.runtimeCapabilityRequest && typeof runtime.requestCapabilityGroup === "function") {
      app.ports.runtimeCapabilityRequest.subscribe(function (req) {
        if (!req || typeof req.roundRef !== "string" || !Array.isArray(req.names)) return;
        var attempt = 0;
        var sendRequest = function () {
          var admission;
          try { admission = runtime.requestCapabilityGroup({ roundRef: req.roundRef, names: req.names }); }
          catch (err) { admission = { kind: "unknown", reason: "transport-error" }; }
          var status = admission && admission.kind === "transport-admitted" ? "transport-admitted"
            : admission && admission.kind === "blocked" ? "blocked:" + admission.reason : "unknown";
          if (status === "blocked:backpressure" && attempt < 2) {
            attempt += 1;
            globalThis.setTimeout(sendRequest, 100 * attempt);
            return;
          }
          try { app.ports.runtimeCapabilityAdmission.send({ roundRef: req.roundRef, names: req.names, status: status }); } catch (err) { /* Elm retired */ }
        };
        sendRequest();
      });
    }

    if (runtime && app.ports.runtimeCapabilityEnd && typeof runtime.endCapabilityRound === "function") {
      app.ports.runtimeCapabilityEnd.subscribe(function (req) {
        if (!req || typeof req.roundRef !== "string") return;
        var attempt = 0;
        var sendEnd = function () {
          var admission;
          try { admission = runtime.endCapabilityRound(req.roundRef); }
          catch (err) { admission = { kind: "unknown", reason: "transport-error" }; }
          var status = admission && admission.kind === "transport-admitted" ? "transport-admitted"
            : admission && admission.kind === "blocked" ? "blocked:" + admission.reason : "unknown";
          if (status === "blocked:backpressure" && attempt < 2) {
            attempt += 1;
            globalThis.setTimeout(sendEnd, 100 * attempt);
            return;
          }
          try { app.ports.runtimeCapabilityAdmission.send({ roundRef: req.roundRef, names: [], status: status }); } catch (err) { /* Elm retired */ }
        };
        sendEnd();
      });
    }

    /* Password input remains DOM-owned. The request is fenced to the live
       socket/account generation before the field is read and cleared. */
    if (runtime && app.ports.runtimePrivateIdentify && typeof runtime.privateIdentify === "function") {
      app.ports.runtimePrivateIdentify.subscribe(function (req) {
        if (!req || typeof req.account !== "string" || typeof req.requestId !== "string"
          || !/^[A-Za-z][A-Za-z0-9_-]{8,63}$/u.test(req.requestId)
          || typeof req.ownerRef !== "string" || !Number.isSafeInteger(req.accountGeneration)
          || !Number.isSafeInteger(req.connectionGeneration)) return;
        var owner;
        try { owner = runtime.ownerSnapshot(); } catch (_error) { owner = null; }
        if (!owner || owner.ownerRef !== req.ownerRef || owner.accountGeneration !== req.accountGeneration
          || owner.connectionGeneration !== req.connectionGeneration) return;
        var input = document.getElementById("connection-password");
        var password = input && typeof input.value === "string" ? input.value : "";
        if (input) input.value = "";
        var refuse = function (reason) {
          try { if (app.ports.privateIdentifyRefused) app.ports.privateIdentifyRefused.send({ requestId: req.requestId, reason: reason }); }
          catch (_error) { /* port gone */ }
        };
        var current;
        try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
        if (!current || current.ownerRef !== req.ownerRef || current.accountGeneration !== req.accountGeneration
          || current.connectionGeneration !== req.connectionGeneration) { refuse("owner"); return; }
        if (!password || new TextEncoder().encode(password).byteLength < 8) { refuse("password"); return; }
        var admission = null;
        try { admission = runtime.privateIdentify({ account: req.account, password: password, requestId: req.requestId,
          ownerRef: req.ownerRef, accountGeneration: req.accountGeneration, connectionGeneration: req.connectionGeneration }); }
        catch (_error) { /* never log credentials */ }
        if (!admission || admission.kind === "blocked") refuse(admission && admission.reason ? String(admission.reason) : "blocked");
      });
    }

    if (runtime && app.ports.runtimePrivateReport && typeof runtime.privateReport === "function") {
      app.ports.runtimePrivateReport.subscribe(function (req) {
        if (!req || (req.action !== "info" && req.action !== "submit")) return;
        try {
          var owner = runtime.ownerSnapshot();
          if (owner.ownerRef !== req.ownerRef || owner.accountGeneration !== req.accountGeneration
            || owner.connectionGeneration !== req.connectionGeneration) return;
          var field = req.action === "submit" && typeof document !== "undefined"
            ? document.getElementById("onyx-private-report-note") : null;
          var note = field && typeof field.value === "string" ? field.value : "";
          Promise.resolve(runtime.privateReport({ ...req, note: note })).then(function (sent) {
            if (sent && field && field.value === note) field.value = "";
          }).catch(function () { /* report text never goes to diagnostics */ });
        } catch (_error) { /* report text never goes to diagnostics */ }
      });
    }

    if (app.ports.pingObserved) {
      app.ports.pingObserved.subscribe(function () {
        if (keepalive) keepalive.observed();
      });
    }

    /* Invite-link copy: modern clipboard API with the legacy textarea
       fallback, mirroring writeClipboardText (empty text reports
       false; no localStorage fallback — copied values may be secret). */
    if (app.ports.clipboardCopy) {
      app.ports.clipboardCopy.subscribe(function (req) {
        var text = req && typeof req.text === "string" ? req.text : "";
        var tag = req && typeof req.tag === "string" ? req.tag : "";
        copyTextToClipboard(text).then(function (ok) {
          try { app.ports.clipboardResult.send({ tag: tag, ok: !!ok }); } catch (err) { /* port gone */ }
        });
      });
    }

    /* On-device translation (mirroring `BrowserTranslatorAdapter`:
       the browser Translator API behind the request/result ports;
       absent API reports unavailable so callers surface it instead
       of failing silently. Bounds are re-applied here — the Elm
       layer already shapes them — and the request echoes back for
       stale-result guards. The stored target uses the `onyx:`
       prefix like every other localStorage key. Provenance is
       device scope: message text never leaves this browser. */
    if (app.ports.translationConfig) {
      (function sendTranslationConfig() {
        var available;
        var target;
        var browserLang;
        try {
          var api = window.Translator;
          available = !!(api && (api.availability || api.create));
        } catch (err) { available = false; }
        try {
          var nav = window.navigator || {};
          var rawLang = nav.language || (nav.languages && nav.languages[0]) || "en";
          browserLang = String(rawLang || "en");
        } catch (err) { browserLang = "en"; }
        try {
          var stored = window.localStorage ? window.localStorage.getItem("onyx:translation-target") : "";
          target = String(stored || "").trim().toLowerCase().split(/[-_]/)[0] || "";
        } catch (err) { target = ""; }
        try { app.ports.translationConfig.send({ available: available, target: target, browserLang: browserLang }); } catch (err) { /* port gone */ }
      })();
    }
    /* Stored on-device translation target (mirroring
       `setTranslationTarget`: normalised upstream; the write is
       best-effort like the other preference slots). */
    if (app.ports.translationTargetSave) {
      app.ports.translationTargetSave.subscribe(function (req) {
        try {
          if (window.localStorage) window.localStorage.setItem("onyx:translation-target", String((req && req.target) || ""));
        } catch (err) { /* storage unavailable — non-fatal */ }
      });
    }
    /* One language detector, created lazily; a small LRU of translator
       instances keyed "source>target", destroyed on eviction so per-message
       requests never pile up model instances. */
    var TRANSLATOR_CACHE_MAX = 4;
    var translatorCache = new Map();
    var languageDetector = null;
    function translationPrimaryTag(tag) {
      return String(tag || "").toLowerCase().split("-")[0];
    }
    function detectTranslationSource(text) {
      var Detector = window.LanguageDetector;
      if (!Detector || typeof Detector.create !== "function") return Promise.resolve(null);
      if (!languageDetector) {
        languageDetector = Promise.resolve().then(function () { return Detector.create(); }).catch(function () {
          languageDetector = null;
          return null;
        });
      }
      return languageDetector.then(function (detector) {
        if (!detector || typeof detector.detect !== "function") return null;
        return Promise.resolve(detector.detect(text)).then(function (results) {
          var top = Array.isArray(results) ? results[0] : null;
          var lang = top && typeof top.detectedLanguage === "string" ? top.detectedLanguage : "";
          return (!lang || lang === "und" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(lang)) ? null : lang;
        });
      }).catch(function () { return null; });
    }
    function destroyTranslator(entry) {
      Promise.resolve(entry).then(function (instance) {
        if (instance && typeof instance.destroy === "function") {
          try { instance.destroy(); } catch (err) { /* already gone */ }
        }
      }, function () { /* never created */ });
    }
    function translatorFor(api, sourceLang, targetLang) {
      var key = sourceLang + ">" + targetLang;
      if (translatorCache.has(key)) {
        var hit = translatorCache.get(key);
        translatorCache.delete(key);
        translatorCache.set(key, hit);
        return hit;
      }
      var options = { sourceLanguage: sourceLang, targetLanguage: targetLang };
      var created = Promise.resolve().then(function () {
        return typeof api.availability === "function" ? api.availability(options) : "available";
      }).then(function (availability) {
        if (availability === "unavailable") return null;
        return api.create(options);
      }).then(function (instance) {
        if (!instance) translatorCache.delete(key);
        return instance || null;
      }, function () {
        translatorCache.delete(key);
        return null;
      });
      translatorCache.set(key, created);
      while (translatorCache.size > TRANSLATOR_CACHE_MAX) {
        var oldest = translatorCache.keys().next().value;
        var evicted = translatorCache.get(oldest);
        translatorCache.delete(oldest);
        destroyTranslator(evicted);
      }
      return created;
    }
    if (app.ports.translateRequest) {
      app.ports.translateRequest.subscribe(function (req) {
        function done(ok, text) {
          try {
            app.ports.translateResult.send({
              msgid: req.msgid,
              lang: req.lang,
              source: req.source,
              ok: !!ok,
              text: String(text || "")
            });
          } catch (err) { /* port gone */ }
        }
        try {
          var translator = window.Translator;
          if (!translator || !translator.create) { done(false, ""); return; }
          var text = String(req.text).slice(0, 4096);
          var target = String(req.targetLang || "");
          if (!target) { done(false, ""); return; }
          /* TranslatorCreateOptions requires sourceLanguage as well as
             targetLanguage; the port carries only the target, so detect
             the source on device. No detector, no translation. */
          detectTranslationSource(text).then(function (sourceLang) {
            if (!sourceLang) return { ok: false };
            if (translationPrimaryTag(sourceLang) === translationPrimaryTag(target)) return { ok: true, text: text };
            return translatorFor(translator, sourceLang, target).then(function (instance) {
              if (!instance) return { ok: false };
              return Promise.resolve(instance.translate(text)).then(function (translated) {
                return { ok: true, text: String(translated) };
              });
            });
          }).then(function (outcome) {
            if (outcome && outcome.ok) done(true, String(outcome.text).slice(0, 8192));
            else done(false, "");
          }, function () { done(false, ""); });
        } catch (err) { done(false, ""); }
      });
    }

    /* Appearance slots, mirroring lib/prefs + theme storage: five
       small reads in one snapshot (Elm validates fail-closed), one
       write per change, and one DOM application per state change
       (data-* prefs attrs + data-theme / color-scheme, mirroring
       applyPreferences and the attribute half of applyThemeToDom;
       full token-var commit rides the ThemeStudio slice). */
    function readSlot(key) {
      try {
        if (typeof window === "undefined" || !window.localStorage) return "";
        var raw = window.localStorage.getItem(key);
        return typeof raw === "string" ? raw : "";
      } catch (err) { return ""; }
    }
    function writeSlot(key, value) {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        window.localStorage.setItem(key, value);
      } catch (err) { /* storage unavailable / quota — non-fatal */ }
    }
    if (app.ports.appearanceRequest) {
      app.ports.appearanceRequest.subscribe(function () {
        try {
          app.ports.appearanceSnapshot.send({
            prefsJson: readSlot("onyx:preferences"),
            legacyContrast: readSlot("onyx:high-contrast"),
            sceneMotion: readSlot("onyx:scene-motion"),
            themeId: readSlot("onyx:theme"),
            customThemesJson: readSlot("onyx:custom-themes"),
            backgroundId: readSlot("onyx:bg"),
            eyeDropperSupported: (typeof window !== "undefined" && typeof window.EyeDropper === "function"),
          });
        } catch (err) { /* snapshot is best-effort; Elm defaults cover */ }
      });
    }
    if (app.ports.studioStoreCustomThemes) {
      app.ports.studioStoreCustomThemes.subscribe(function (req) {
        if (req && typeof req.json === "string") writeSlot("onyx:custom-themes", req.json);
      });
    }
    /* Cross-tab custom-theme coherence (mirroring the provider storage
       handler): another tab's write re-revives here; Elm falls back off
       a deleted active theme and forces a palette re-apply. */
    if (app.ports.studioCustomThemes && typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("storage", function (event) {
        try {
          if (event && event.storageArea && event.storageArea !== window.localStorage) return;
          if (event && event.key !== null && event.key !== "onyx:custom-themes" && event.key !== "onyx:theme") return;
          app.ports.studioCustomThemes.send({ json: readSlot("onyx:custom-themes") });
        } catch (err) { /* refresh is best-effort */ }
      });
    }
    /* Voice engine lifecycle feed: snapshots flow one way into Elm via
       voiceCallHub; Elm validates fail-closed and never commands the
       engine (the hub renders no join/accept/start control). */
    /* One shared feed for engine events and command outcomes, so
       startedAt/established tracking never diverges between them. */
    var voicePush = mountVoiceFeed(app);
    /* Voice command direction (mirroring `joinVoiceChannel` /
       `leaveVoiceChannel` guards): Elm validated socket + channel, so
       the bridge only resolves the engine. Without a mounted engine
       the join feeds joinFailed (the oracle's error-toast path —
       never a phantom call); leave/mute without an engine no-op.
       Promise rejections feed the same failed outcome. */
    function voiceEngine() {
      var hook = (typeof window !== "undefined") ? window.OnyxVoiceEngine : undefined;
      return (hook && typeof hook === "object") ? hook : null;
    }
    function voiceFailed(channel) {
      voicePush({ state: "idle", nick: "", channel: channel || null, joinFailed: true });
    }
    if (app.ports.voiceJoin) {
      app.ports.voiceJoin.subscribe(function (req) {
        var channel = req && typeof req.channel === "string" ? req.channel : "";
        var video = !!(req && req.video);
        if (!channel) return;
        var engine = voiceEngine();
        if (!engine || typeof engine.joinVoice !== "function") {
          voiceFailed(channel);
          return;
        }
        try {
          var done = engine.joinVoice(channel, { video: video });
          if (done && typeof done.then === "function") {
            done.then(null, function () { voiceFailed(channel); });
          }
        } catch (err) {
          voiceFailed(channel);
        }
      });
    }
    if (app.ports.voiceLeave) {
      app.ports.voiceLeave.subscribe(function (req) {
        var channel = req && typeof req.channel === "string" ? req.channel : "";
        if (!channel) return;
        var engine = voiceEngine();
        if (!engine || typeof engine.leaveRoom !== "function") return;
        try { engine.leaveRoom(channel); } catch (err) { /* leave is best-effort */ }
      });
    }
    if (app.ports.voiceMute) {
      app.ports.voiceMute.subscribe(function (req) {
        var engine = voiceEngine();
        if (!engine || typeof engine.setMuted !== "function") return;
        try { engine.setMuted(!!(req && req.muted)); } catch (err) { /* mute is best-effort */ }
      });
    }
    if (app.ports.appearanceStorePrefs) {
      app.ports.appearanceStorePrefs.subscribe(function (req) {
        if (req && typeof req.json === "string") writeSlot("onyx:preferences", req.json);
      });
    }
    /* Owner remembered from `friendsRequest` (Elm already lowercases the
       identity). Saves keep their plain keys and also mirror the oracle
       owner document. A save before any announce writes the plain key
       only. Ownerless oracle keys are purged on announce, never claimed. */
    var deviceSlotOwner = null;
    var DEVICE_SLOT_MAX_CHARS = 128 * 1024;
    function rememberDeviceSlotOwner(req) {
      if (!req || typeof req.serverUrl !== "string" || typeof req.identity !== "string") return;
      var serverUrl = req.serverUrl;
      var identity = req.identity.toLowerCase();
      if (
        serverUrl.length === 0 || serverUrl.length > 2048 || serverUrl !== serverUrl.trim()
        || identity.length === 0 || identity.length > 256 || identity !== identity.trim()
      ) return;
      deviceSlotOwner = { serverUrl: serverUrl, identity: identity };
    }
    function deviceSlotStorageKey(base) {
      if (!base || !deviceSlotOwner) return null;
      try {
        return base + ":owner:" + encodeURIComponent(JSON.stringify([deviceSlotOwner.serverUrl, deviceSlotOwner.identity]));
      } catch (err) { return null; }
    }
    function writeDeviceSlot(base, json) {
      var key = deviceSlotStorageKey(base);
      if (key) writeSlot(key, json);
    }
    function removeDeviceSlot(base) {
      var key = deviceSlotStorageKey(base);
      if (!key) return;
      try {
        if (typeof window !== "undefined" && window.localStorage) window.localStorage.removeItem(key);
      } catch (err) { /* storage unavailable */ }
    }
    function readDeviceJson(base) {
      var key = deviceSlotStorageKey(base);
      if (!key) return null;
      try {
        if (typeof window === "undefined" || !window.localStorage) return null;
        var raw = window.localStorage.getItem(key);
        if (typeof raw !== "string" || raw.length > DEVICE_SLOT_MAX_CHARS) return null;
        return JSON.parse(raw);
      } catch (err) { return null; }
    }
    function readDeviceArray(base) {
      var parsed = readDeviceJson(base);
      return Array.isArray(parsed) ? parsed : [];
    }
    function readDeviceObject(base) {
      var parsed = readDeviceJson(base);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return parsed;
    }
    function purgeLegacyDeviceSlots() {
      var keys = [
        "onyx:ignored-users", "onyx:muted-dms", "onyx:highlight-words",
        "onyx:channel-notify", "onyx:autojoin", "onyx:channel-colors", "onyx:followed"
      ];
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        keys.forEach(function (key) { window.localStorage.removeItem(key); });
      } catch (err) { /* storage unavailable */ }
    }
    function publishDeviceSlots() {
      if (!app.ports.deviceSlotsLoaded || !deviceSlotOwner) return;
      try {
        app.ports.deviceSlotsLoaded.send({
          ignored: readDeviceArray("onyx:ignored-users"),
          muted: readDeviceArray("onyx:muted-dms"),
          highlight: readDeviceArray("onyx:highlight-words"),
          autoJoin: readDeviceArray("onyx:autojoin"),
          followed: readDeviceArray("onyx:followed"),
          notify: readDeviceObject("onyx:channel-notify"),
          colors: readDeviceObject("onyx:channel-colors")
        });
      } catch (err) { /* port gone */ }
    }
    /* Ignore/mute blocklists: Elm normalizes fail-closed; the bridge
       persists the validated arrays on the plain keys and, once an owner
       is known, on `onyx:ignored-users:owner:…` / `onyx:muted-dms:owner:…`. */
    if (app.ports.blocklistsSave) {
      app.ports.blocklistsSave.subscribe(function (req) {
        if (!req) return;
        if (Array.isArray(req.ignored)) {
          var ignoredJson = JSON.stringify(req.ignored);
          writeSlot("onyx:ignored-users", ignoredJson);
          if (req.ignored.length === 0) removeDeviceSlot("onyx:ignored-users");
          else writeDeviceSlot("onyx:ignored-users", ignoredJson);
        }
        if (Array.isArray(req.muted)) {
          var mutedJson = JSON.stringify(req.muted);
          writeSlot("onyx:muted-dms", mutedJson);
          if (req.muted.length === 0) removeDeviceSlot("onyx:muted-dms");
          else writeDeviceSlot("onyx:muted-dms", mutedJson);
        }
      });
    }
    /* Followed conversations: plain `onyx:followed` plus the owner
       document (`onyx:followed:owner:…`) once an owner is known. The
       oracle always writes the array, including an empty one. */
    if (app.ports.followedSave) {
      app.ports.followedSave.subscribe(function (req) {
        if (req && Array.isArray(req.keys)) {
          var followedJson = JSON.stringify(req.keys);
          writeSlot("onyx:followed", followedJson);
          writeDeviceSlot("onyx:followed", followedJson);
        }
      });
    }
    /* Highlight terms: Elm normalizes fail-closed (trim/lower, 256-char
       cap, no controls, 128 max); the bridge persists the validated
       array under `onyx:highlight-words` and the owner document. An
       emptied list removes both keys, mirroring `saveHighlightWords`. */
    if (app.ports.highlightWordsSave) {
      app.ports.highlightWordsSave.subscribe(function (req) {
        if (!req || !Array.isArray(req.words)) return;
        try {
          if (req.words.length === 0) {
            if (typeof window !== "undefined" && window.localStorage) {
              window.localStorage.removeItem("onyx:highlight-words");
            }
            removeDeviceSlot("onyx:highlight-words");
          } else {
            var highlightJson = JSON.stringify(req.words);
            writeSlot("onyx:highlight-words", highlightJson);
            writeDeviceSlot("onyx:highlight-words", highlightJson);
          }
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    /* DND axes: `onyx:dnd-enabled` always written ("true"/"false"),
       `onyx:dnd-until` written or removed when null — mirroring
       `setDndEnabled` / `setDndUntil`. */
    if (app.ports.dndSave) {
      app.ports.dndSave.subscribe(function (req) {
        if (!req || typeof req.enabled !== "boolean") return;
        try {
          writeSlot("onyx:dnd-enabled", String(req.enabled));
          if (req.until === null || req.until === undefined) {
            if (typeof window !== "undefined" && window.localStorage) {
              window.localStorage.removeItem("onyx:dnd-until");
            }
          } else if (typeof req.until === "number" && isFinite(req.until)) {
            writeSlot("onyx:dnd-until", String(Math.floor(req.until)));
          }
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    /* Quiet hours are optional on this port. A save that only carries
       enabled/until must not wipe onyx:dnd-quiet-start / end. */
    if (app.ports.dndQuietSave) {
      app.ports.dndQuietSave.subscribe(function (req) {
        if (!req) return;
        try {
          if (typeof req.start === "number" && req.start >= 0 && req.start <= 23) {
            writeSlot("onyx:dnd-quiet-start", String(Math.floor(req.start)));
          }
          if (typeof req.end === "number" && req.end >= 0 && req.end <= 23) {
            writeSlot("onyx:dnd-quiet-end", String(Math.floor(req.end)));
          }
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    if (app.ports.firstHourSeenSave) {
      app.ports.firstHourSeenSave.subscribe(function () {
        try { writeSlot("onyx:first-hour-seen", "1"); } catch (err) { /* non-fatal */ }
      });
    }
    if (app.ports.composerFocus) {
      app.ports.composerFocus.subscribe(function () {
        try {
          var input = document.querySelector(".onyx-composer textarea[aria-label='Message'], .onyx-composer textarea[aria-label='Edit message'], .onyx-composer input[aria-label='Message'], .onyx-composer input[aria-label='Edit message']");
          if (input && typeof input.focus === "function") input.focus();
        } catch (err) { /* no composer mounted */ }
      });
    }
    if (app.ports.navigationLoad) {
      app.ports.navigationLoad.subscribe(function (req) {
        var value = null;
        var key = req && typeof req.key === "string" ? req.key : "";
        try {
          if (key && key.indexOf("onyx:") === 0 && typeof window !== "undefined" && window.localStorage) {
            var raw = window.localStorage.getItem(key);
            if (raw && raw.length <= 2 * 1024 * 1024) value = JSON.parse(raw);
          }
        } catch (err) { value = null; }
        try {
          if (app.ports.navigationLoaded) app.ports.navigationLoaded.send({ key: key, value: value });
        } catch (err) { /* port gone */ }
      });
    }
    if (app.ports.navigationSave) {
      app.ports.navigationSave.subscribe(function (req) {
        if (!req || typeof req.key !== "string" || req.key.indexOf("onyx:") !== 0 || typeof req.json !== "string" || req.json.length > 2 * 1024 * 1024) return;
        try { writeSlot(req.key, req.json); } catch (err) { /* non-fatal */ }
      });
    }
    /* Per-room notify levels: Elm normalizes fail-closed (lowercase
       `#`/`&` keys, `mentions`/`none` only, 256 cap); the bridge writes
       the `{ [channel]: level }` object under `onyx:channel-notify` and
       the owner document. An emptied map removes both keys, mirroring
       `saveChannelNotify`. */
    if (app.ports.channelNotifySave) {
      app.ports.channelNotifySave.subscribe(function (req) {
        if (!req || !Array.isArray(req.entries)) return;
        try {
          var obj = {};
          req.entries.forEach(function (entry) {
            if (entry && typeof entry.channel === "string" && typeof entry.level === "string") {
              obj[entry.channel] = entry.level;
            }
          });
          if (Object.keys(obj).length === 0) {
            if (typeof window !== "undefined" && window.localStorage) {
              window.localStorage.removeItem("onyx:channel-notify");
            }
            removeDeviceSlot("onyx:channel-notify");
          } else {
            var notifyJson = JSON.stringify(obj);
            writeSlot("onyx:channel-notify", notifyJson);
            writeDeviceSlot("onyx:channel-notify", notifyJson);
          }
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    /* Starred rooms: Elm normalizes fail-closed (trim+lower, `#`/`&`
       lead, 128-char cap, no space/comma/controls, 256 max); the bridge
       writes the validated array under the plain
       `onyx:starred-channels` key. The owner document is a separate
       `navigationSave` (`onyx:channel-navigation:owner:…`) so this
       legacy array can stay without clobbering folders. An emptied set
       removes the key, like the highlight/notify rails. */
    if (app.ports.starredSave) {
      app.ports.starredSave.subscribe(function (req) {
        if (!req || !Array.isArray(req.channels)) return;
        try {
          if (req.channels.length === 0) {
            if (typeof window !== "undefined" && window.localStorage) {
              window.localStorage.removeItem("onyx:starred-channels");
            }
          } else {
            writeSlot("onyx:starred-channels", JSON.stringify(req.channels));
          }
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    /* Forum-pinned rooms: Elm normalizes fail-closed (trim+lower, `#`/`&`
       lead, 128-char cap, no space/comma/controls, 256 max); the bridge
       writes the validated array under the plain
       `onyx:forum-channels` key. Forum pins also land in the owner
       navigation document via `navigationSave`. An emptied set removes
       the key, like the starred rail. */
    if (app.ports.forumChannelsSave) {
      app.ports.forumChannelsSave.subscribe(function (req) {
        if (!req || !Array.isArray(req.channels)) return;
        try {
          if (req.channels.length === 0) {
            if (typeof window !== "undefined" && window.localStorage) {
              window.localStorage.removeItem("onyx:forum-channels");
            }
          } else {
            writeSlot("onyx:forum-channels", JSON.stringify(req.channels));
          }
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    /* Auto-join rooms: Elm normalizes fail-closed (trim+lower, `#`/`&`
       lead, 128-char cap, no space/comma/controls, first-wins dedupe,
       128 max, insertion-ordered); the bridge writes the validated array
       under `onyx:autojoin-channels`. The oracle base is `onyx:autojoin`
       (purged when ownerless), so the owner document is
       `onyx:autojoin:owner:…`. An emptied list removes both keys. */
    if (app.ports.autoJoinSave) {
      app.ports.autoJoinSave.subscribe(function (req) {
        if (!req || !Array.isArray(req.channels)) return;
        try {
          if (req.channels.length === 0) {
            if (typeof window !== "undefined" && window.localStorage) {
              window.localStorage.removeItem("onyx:autojoin-channels");
            }
            removeDeviceSlot("onyx:autojoin");
          } else {
            var autoJoinJson = JSON.stringify(req.channels);
            writeSlot("onyx:autojoin-channels", autoJoinJson);
            writeDeviceSlot("onyx:autojoin", autoJoinJson);
          }
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    /* Room accent labels: Elm normalizes fail-closed (lowercase
       `#`/`&` room keys, hex-only `#rgb`/`#rgba`/`#rrggbb`/`#rrggbbaa`
       colors, 256 cap with duplicate-key overwrite); the bridge writes
       the `{ [channel]: color }` object under
       `onyx:channel-color-labels`. The oracle base is
       `onyx:channel-colors` (purged when ownerless), so the owner
       document is `onyx:channel-colors:owner:…`. An emptied map removes
       both keys. */
    if (app.ports.channelColorsSave) {
      app.ports.channelColorsSave.subscribe(function (req) {
        if (!req || !Array.isArray(req.entries)) return;
        try {
          var obj = {};
          req.entries.forEach(function (entry) {
            if (entry && typeof entry.channel === "string" && typeof entry.color === "string") {
              obj[entry.channel] = entry.color;
            }
          });
          if (Object.keys(obj).length === 0) {
            if (typeof window !== "undefined" && window.localStorage) {
              window.localStorage.removeItem("onyx:channel-color-labels");
            }
            removeDeviceSlot("onyx:channel-colors");
          } else {
            var colorsJson = JSON.stringify(obj);
            writeSlot("onyx:channel-color-labels", colorsJson);
            writeDeviceSlot("onyx:channel-colors", colorsJson);
          }
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    /* Keep only the local clock conversion used by the private scheduled
       editor. These helpers never persist or dispatch schedule content. */
    function scheduleLocalParts(date) {
      function two(value) { return String(value).padStart(2, "0"); }
      return String(date.getFullYear()).padStart(4, "0") + "-" + two(date.getMonth() + 1) + "-" + two(date.getDate());
    }
    function nextScheduleHour(now, hour) {
      var date = new Date(now);
      if (!Number.isFinite(date.getTime()) || !Number.isInteger(hour) || hour < 0 || hour > 23) return null;
      date.setDate(date.getDate() + 1);
      date.setHours(hour, 0, 0, 0);
      var result = date.getTime();
      return Number.isSafeInteger(result) ? result : null;
    }
    function toScheduleLocalValue(now) {
      var date = new Date(now);
      if (!Number.isFinite(date.getTime())) return "";
      return scheduleLocalParts(date) + "T" + String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
    }

    /* Scheduled plaintext persistence and legacy owner-blind claims are retired.
       All schedule operations now go through runtime scheduled custody. */
    if (app.ports.scheduleClockRequest) {
      app.ports.scheduleClockRequest.subscribe(function () {
        var now = Date.now();
        try {
          app.ports.scheduleClockResult.send({
            tomorrow9: nextScheduleHour(now, 9),
            minLocal: toScheduleLocalValue(now)
          });
        } catch (err) { /* port gone */ }
      });
    }
    if (app.ports.scheduleParseRequest) {
      app.ports.scheduleParseRequest.subscribe(function (req) {
        var value = req && typeof req.value === "string" ? req.value : "";
        var trimmed = value.trim();
        var epoch = null;
        if (trimmed) {
          var ms = new Date(trimmed).getTime();
          if (Number.isFinite(ms)) epoch = ms;
        }
        try {
          app.ports.scheduleParseResult.send({ value: value, epoch: epoch });
        } catch (err) { /* port gone */ }
      });
    }
    /* Default device-memory search mode (`onyx:vault-search-mode`):
       Elm validates against the three known modes before sending. */
    if (app.ports.vaultSearchModeSave) {
      app.ports.vaultSearchModeSave.subscribe(function (req) {
        if (req && (req.mode === "exact" || req.mode === "semantic" || req.mode === "hybrid")) {
          writeSlot("onyx:vault-search-mode", req.mode);
        }
      });
    }
    /* Identity profile memory (`onyx:identity-profile:owner:<key>`,
       mirroring `identityProfileMemory.ts`): Elm owns
       validation/normalization, so the bridge only merges the two
       status keys into the stored JSON — sibling fields owned by the
       Solid client are never touched — purges legacy ownerless keys
       on access, enforces the 16 KiB read cap, and parses the ISO
       expiry with `Date.parse` (fail-closed to null). Only the latest
       requested owner resolves, so a stale load after an account or
       nick switch can never overwrite the new owner's state. */
    var IDENTITY_PROFILE_BASE_KEY = "onyx:identity-profile";
    var IDENTITY_PROFILE_MAX_CHARS = 16 * 1024;
    var LEGACY_IDENTITY_PROFILE_KEYS = [
      "onyx:custom-status",
      "onyx:custom-status-expiry",
      "onyx:self-display-name",
      "onyx:selfBio",
      "onyx:selfPronouns",
      "onyx:selfBannerUrl",
      "ocean-custom-status",
      "ocean-custom-status-expiry",
      "ocean-self-display-name",
      "ocean-selfBio",
      "ocean-selfPronouns",
      "ocean-selfBannerUrl"
    ];
    var identityProfilePendingKey = null;
    function identityProfileOwnerKey(serverUrl, identity) {
      if (typeof serverUrl !== "string" || !serverUrl) return null;
      if (typeof identity !== "string" || !identity) return null;
      try {
        return IDENTITY_PROFILE_BASE_KEY + ":owner:" + encodeURIComponent(JSON.stringify([serverUrl, identity]));
      } catch (err) { return null; }
    }
    function purgeLegacyIdentityProfile() {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        window.localStorage.removeItem(IDENTITY_PROFILE_BASE_KEY);
        for (var i = 0; i < LEGACY_IDENTITY_PROFILE_KEYS.length; i++) {
          window.localStorage.removeItem(LEGACY_IDENTITY_PROFILE_KEYS[i]);
        }
      } catch (err) { /* storage unavailable — non-fatal */ }
    }
    function readIdentityProfileSlot(key) {
      try {
        if (typeof window === "undefined" || !window.localStorage) return {};
        var raw = window.localStorage.getItem(key);
        if (typeof raw !== "string") return {};
        if (raw.length > IDENTITY_PROFILE_MAX_CHARS) return {};
        var parsed = JSON.parse(raw);
        return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
      } catch (err) { return {}; }
    }
    if (app.ports.identityProfileSave) {
      app.ports.identityProfileSave.subscribe(function (req) {
        var key = (req && identityProfileOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key) return;
        var stored = readIdentityProfileSlot(key);
        if (typeof req.status === "string" && req.status) stored.customStatus = req.status;
        else delete stored.customStatus;
        if (typeof req.expiryIso === "string" && req.expiryIso) stored.customStatusExpiry = req.expiryIso;
        else delete stored.customStatusExpiry;
        try {
          if (typeof window === "undefined" || !window.localStorage) return;
          purgeLegacyIdentityProfile();
          if (Object.keys(stored).length === 0) window.localStorage.removeItem(key);
          else window.localStorage.setItem(key, JSON.stringify(stored));
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    if (app.ports.identityProfileRequest) {
      app.ports.identityProfileRequest.subscribe(function (req) {
        var key = (req && identityProfileOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key || !app.ports.identityProfileLoaded) return;
        identityProfilePendingKey = key;
        purgeLegacyIdentityProfile();
        var stored = readIdentityProfileSlot(key);
        var status = (typeof stored.customStatus === "string") ? stored.customStatus : "";
        var expiryMs = null;
        if (typeof stored.customStatusExpiry === "string" && stored.customStatusExpiry) {
          var parsed = Date.parse(stored.customStatusExpiry);
          if (Number.isFinite(parsed)) expiryMs = parsed;
        }
        if (identityProfilePendingKey !== key) return;
        identityProfilePendingKey = null;
        try {
          app.ports.identityProfileLoaded.send({ status: status, expiryMs: expiryMs });
        } catch (err) { /* Elm tore down — non-fatal */ }
      });
    }
    /* Owner-scoped topic history (mirroring `topicHistory.ts`:
       `onyx:topic-history:owner:<owner>` slots, the bare legacy key
       purged instead of claimed, a 1 MiB read cap, and bounded
       re-parsing on every read and write). */
    var TOPIC_HISTORY_BASE_KEY = "onyx:topic-history";
    var TOPIC_HISTORY_MAX_CHARS = 1024 * 1024;
    var TOPIC_HISTORY_MAX_CHANNELS = 128;
    var TOPIC_HISTORY_MAX_TOPICS = 10;
    function topicHistoryOwnerKey(serverUrl, identity) {
      if (typeof serverUrl !== "string" || !serverUrl) return null;
      if (typeof identity !== "string" || !identity) return null;
      try {
        return TOPIC_HISTORY_BASE_KEY + ":owner:" + encodeURIComponent(JSON.stringify([serverUrl, identity]));
      } catch (err) { return null; }
    }
    function purgeLegacyTopicHistory() {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        window.localStorage.removeItem(TOPIC_HISTORY_BASE_KEY);
      } catch (err) { /* storage unavailable — non-fatal */ }
    }
    function normalizeTopicHistoryChannel(value) {
      if (typeof value !== "string") return null;
      var channel = value.trim().toLowerCase();
      if (!channel || channel.length > 128) return null;
      var first = channel.charAt(0);
      if (first !== "#" && first !== "&") return null;
      if (/[\s,\x00-\x1f\x7f]/u.test(channel)) return null;
      return channel;
    }
    function normalizeTopicHistoryText(value) {
      if (typeof value !== "string") return null;
      var topic = value.trim();
      if (!topic) return null;
      if (/[\x00\r\n\x7f]/u.test(topic)) return null;
      return topic.slice(0, 2048);
    }
    function parseTopicHistorySlot(raw) {
      var history = {};
      var count = 0;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return history;
      var channels = Object.keys(raw);
      for (var i = 0; i < channels.length && i < 4096; i++) {
        var key = normalizeTopicHistoryChannel(channels[i]);
        if (!key) continue;
        var fresh = !Object.prototype.hasOwnProperty.call(history, key);
        if (fresh && count >= TOPIC_HISTORY_MAX_CHANNELS) break;
        var rows = raw[channels[i]];
        if (!Array.isArray(rows)) continue;
        var topics = [];
        for (var j = 0; j < rows.length; j++) {
          var entry = normalizeTopicHistoryText(rows[j]);
          if (!entry || topics.indexOf(entry) !== -1) continue;
          topics.push(entry);
          if (topics.length >= TOPIC_HISTORY_MAX_TOPICS) break;
        }
        if (topics.length === 0) continue;
        history[key] = topics;
        if (fresh) count++;
      }
      return history;
    }
    function readTopicHistorySlot(key) {
      try {
        if (typeof window === "undefined" || !window.localStorage) return {};
        var raw = window.localStorage.getItem(key);
        if (typeof raw !== "string") return {};
        if (raw.length > TOPIC_HISTORY_MAX_CHARS) return {};
        return parseTopicHistorySlot(JSON.parse(raw));
      } catch (err) { return {}; }
    }
    if (app.ports.topicHistorySave) {
      app.ports.topicHistorySave.subscribe(function (req) {
        var key = (req && topicHistoryOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key) return;
        var history = parseTopicHistorySlot(req.history);
        try {
          if (typeof window === "undefined" || !window.localStorage) return;
          purgeLegacyTopicHistory();
          if (Object.keys(history).length === 0) window.localStorage.removeItem(key);
          else window.localStorage.setItem(key, JSON.stringify(history));
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    if (app.ports.topicHistoryRequest) {
      app.ports.topicHistoryRequest.subscribe(function (req) {
        var key = (req && topicHistoryOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key || !app.ports.topicHistoryLoaded) return;
        purgeLegacyTopicHistory();
        var history = readTopicHistorySlot(key);
        try {
          app.ports.topicHistoryLoaded.send(history);
        } catch (err) { /* Elm tore down — non-fatal */ }
      });
    }
    /* Device-local topic read cursors (mirroring `topicReadLedger.ts`:
       `onyx:topic-read-ledger:owner:<owner>` slots byte-matching
       `deviceMemoryStorageKey`, the bare legacy key purged instead of
       claimed, a 512 KiB read cap with no parse when over cap, and
       bounded re-validation on every read and write. Elm owns
       normalization (TopicRead); the bridge shape-checks rows and drops
       extras, so forged port calls can only store metadata-shaped rows.
       An emptied ledger removes the key. Only the latest requested owner
       resolves, and its cross-tab writes re-send through
       `topicReadLoaded`, mirroring the subscribe/publish path. */
    var TOPIC_READ_BASE_KEY = "onyx:topic-read-ledger";
    var TOPIC_READ_MAX_CHARS = 512 * 1024;
    var TOPIC_READ_MAX_ROWS = 4096;
    var topicReadPendingKey = null;
    function topicReadOwnerKey(serverUrl, identity) {
      if (typeof serverUrl !== "string" || !serverUrl) return null;
      if (typeof identity !== "string" || !identity) return null;
      try {
        return TOPIC_READ_BASE_KEY + ":owner:" + encodeURIComponent(JSON.stringify([serverUrl, identity]));
      } catch (err) { return null; }
    }
    function purgeLegacyTopicRead() {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        window.localStorage.removeItem(TOPIC_READ_BASE_KEY);
      } catch (err) { /* storage unavailable — non-fatal */ }
    }
    function isTopicReadRow(row) {
      if (!row || typeof row !== "object" || Array.isArray(row)) return false;
      if (typeof row.channel !== "string" || typeof row.topic !== "string") return false;
      if (typeof row.lastReadMessageId !== "string") return false;
      return typeof row.lastReadAt === "number" && isFinite(row.lastReadAt);
    }
    function parseTopicReadSlot(raw) {
      var rows = [];
      if (!Array.isArray(raw)) return rows;
      for (var i = 0; i < raw.length && i < TOPIC_READ_MAX_ROWS; i++) {
        var row = raw[i];
        if (!isTopicReadRow(row)) continue;
        rows.push({
          channel: row.channel,
          topic: row.topic,
          lastReadMessageId: row.lastReadMessageId,
          lastReadAt: row.lastReadAt,
        });
      }
      return rows;
    }
    function readTopicReadSlot(key) {
      try {
        if (typeof window === "undefined" || !window.localStorage) return [];
        var raw = window.localStorage.getItem(key);
        if (typeof raw !== "string") return [];
        if (raw.length > TOPIC_READ_MAX_CHARS) return [];
        return parseTopicReadSlot(JSON.parse(raw));
      } catch (err) { return []; }
    }
    if (app.ports.topicReadSave) {
      app.ports.topicReadSave.subscribe(function (req) {
        var key = (req && topicReadOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key) return;
        var rows = parseTopicReadSlot(req && req.markers);
        try {
          if (typeof window === "undefined" || !window.localStorage) return;
          purgeLegacyTopicRead();
          if (rows.length === 0) window.localStorage.removeItem(key);
          else window.localStorage.setItem(key, JSON.stringify(rows));
        } catch (err) { /* storage unavailable / quota — non-fatal */ }
      });
    }
    if (app.ports.topicReadRequest) {
      app.ports.topicReadRequest.subscribe(function (req) {
        var key = (req && topicReadOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key || !app.ports.topicReadLoaded) return;
        topicReadPendingKey = key;
        purgeLegacyTopicRead();
        var rows = readTopicReadSlot(key);
        try {
          app.ports.topicReadLoaded.send(rows);
        } catch (err) { /* Elm tore down — non-fatal */ }
      });
    }
    /* Cross-tab cursor coherence: another tab's write re-sends through
       the loaded port for the latest requested owner only; Elm
       re-validates fail-closed, so unrelated keys and payloads never
       touch the ledger. */
    if (app.ports.topicReadLoaded && typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("storage", function (event) {
        try {
          if (!topicReadPendingKey) return;
          if (event && event.storageArea && event.storageArea !== window.localStorage) return;
          if (!event || event.key !== topicReadPendingKey) return;
          app.ports.topicReadLoaded.send(readTopicReadSlot(topicReadPendingKey));
        } catch (err) { /* refresh is best-effort */ }
      });
    }
    /* Owner-scoped nick aliases (`onyx:nick-aliases:owner:<owner>`,
       mirroring `nickAliases.ts`): Elm owns validation/normalization,
       so the bridge only returns the stored JSON array verbatim —
       Elm drops non-strings and normalizes (cap, shape, dedupe,
       canonical exclusion) on load. The bare legacy key is purged on
       access instead of claimed, reads cap at 8 KiB, and only the
       latest requested owner resolves so a stale load after an
       account or nick switch can never overwrite the new owner's
       list. Writes stay with the Solid client (Elm has no alias
       management UI yet), so there is no save subscription here. */
    var NICK_ALIASES_BASE_KEY = "onyx:nick-aliases";
    var NICK_ALIASES_MAX_CHARS = 8 * 1024;
    var nickAliasesPendingKey = null;
    function nickAliasesOwnerKey(serverUrl, identity) {
      if (typeof serverUrl !== "string" || !serverUrl) return null;
      if (typeof identity !== "string" || !identity) return null;
      try {
        return NICK_ALIASES_BASE_KEY + ":owner:" + encodeURIComponent(JSON.stringify([serverUrl, identity]));
      } catch (err) { return null; }
    }
    function purgeLegacyNickAliases() {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        window.localStorage.removeItem(NICK_ALIASES_BASE_KEY);
      } catch (err) { /* storage unavailable — non-fatal */ }
    }
    function readNickAliasesSlot(key) {
      try {
        if (typeof window === "undefined" || !window.localStorage) return [];
        var raw = window.localStorage.getItem(key);
        if (typeof raw !== "string") return [];
        if (raw.length > NICK_ALIASES_MAX_CHARS) return [];
        var parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (err) { return []; }
    }
    if (app.ports.nickAliasesRequest) {
      app.ports.nickAliasesRequest.subscribe(function (req) {
        var key = (req && nickAliasesOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key || !app.ports.nickAliasesLoaded) return;
        nickAliasesPendingKey = key;
        purgeLegacyNickAliases();
        var aliases = readNickAliasesSlot(key);
        if (nickAliasesPendingKey !== key) return;
        nickAliasesPendingKey = null;
        try {
          app.ports.nickAliasesLoaded.send(aliases);
        } catch (err) { /* Elm tore down — non-fatal */ }
      });
    }
    /* Owner-scoped contact presence (`onyx:friends:owner:<owner>` and
       `onyx:watch-list:owner:<owner>`, mirroring
       `contactPresenceMemory.ts`): Elm owns validation/normalization,
       so the bridge returns the stored JSON verbatim (capped at
       256 KiB like the oracle's storage guard) and writes the
       verbatim JSON Elm hands back — a null payload removes the key,
       mirroring the empty-list removal. Bare legacy keys purge on
       access; only the latest requested owner resolves. */
    var FRIENDS_BASE_KEY = "onyx:friends";
    var WATCH_LIST_BASE_KEY = "onyx:watch-list";
    var CONTACTS_MAX_CHARS = 256 * 1024;
    var contactsPendingKey = null;
    function contactsOwnerKey(baseKey, serverUrl, identity) {
      if (typeof serverUrl !== "string" || !serverUrl) return null;
      if (typeof identity !== "string" || !identity) return null;
      try {
        return baseKey + ":owner:" + encodeURIComponent(JSON.stringify([serverUrl, identity]));
      } catch (err) { return null; }
    }
    function purgeLegacyContacts() {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        window.localStorage.removeItem(FRIENDS_BASE_KEY);
        window.localStorage.removeItem(WATCH_LIST_BASE_KEY);
      } catch (err) { /* storage unavailable — non-fatal */ }
    }
    function readContactsSlot(key) {
      try {
        if (typeof window === "undefined" || !window.localStorage) return [];
        var raw = window.localStorage.getItem(key);
        if (typeof raw !== "string") return [];
        if (raw.length > CONTACTS_MAX_CHARS) return [];
        var parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (err) { return []; }
    }
    function writeContactsSlot(key, entries) {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        if (entries === null || entries === undefined) {
          window.localStorage.removeItem(key);
        } else if (typeof entries === "string") {
          window.localStorage.setItem(key, entries);
        }
      } catch (err) { /* storage unavailable — non-fatal */ }
    }
    if (app.ports.friendsRequest) {
      app.ports.friendsRequest.subscribe(function (req) {
        rememberDeviceSlotOwner(req);
        if (deviceSlotOwner) {
          purgeLegacyDeviceSlots();
          publishDeviceSlots();
        }
        var key = (req && contactsOwnerKey(FRIENDS_BASE_KEY, req.serverUrl, req.identity)) || null;
        if (!key || !app.ports.friendsLoaded) return;
        contactsPendingKey = key;
        purgeLegacyContacts();
        var friends = readContactsSlot(key);
        if (contactsPendingKey !== key) return;
        contactsPendingKey = null;
        try {
          app.ports.friendsLoaded.send(friends);
        } catch (err) { /* Elm tore down — non-fatal */ }
      });
    }
    if (app.ports.friendsSave) {
      app.ports.friendsSave.subscribe(function (req) {
        var key = (req && contactsOwnerKey(FRIENDS_BASE_KEY, req.serverUrl, req.identity)) || null;
        if (!key) return;
        purgeLegacyContacts();
        writeContactsSlot(key, req.entries);
      });
    }
    if (app.ports.watchListRequest) {
      app.ports.watchListRequest.subscribe(function (req) {
        var key = (req && contactsOwnerKey(WATCH_LIST_BASE_KEY, req.serverUrl, req.identity)) || null;
        if (!key || !app.ports.watchListLoaded) return;
        contactsPendingKey = key;
        purgeLegacyContacts();
        var entries = readContactsSlot(key);
        if (contactsPendingKey !== key) return;
        contactsPendingKey = null;
        try {
          app.ports.watchListLoaded.send(entries);
        } catch (err) { /* Elm tore down — non-fatal */ }
      });
    }
    if (app.ports.watchListSave) {
      app.ports.watchListSave.subscribe(function (req) {
        var key = (req && contactsOwnerKey(WATCH_LIST_BASE_KEY, req.serverUrl, req.identity)) || null;
        if (!key) return;
        purgeLegacyContacts();
        writeContactsSlot(key, req.entries);
      });
    }
    /* CTCP reply config (`onyx:ctcp-config:owner:<owner>`, mirroring
       `ctcpMemory.ts`): Elm owns validation/normalization, so the
       bridge returns the stored JSON verbatim (capped at 64 KiB like
       the oracle's storage guard); a missing/unparsable slot resolves
       to null so Elm falls back to the defaults field-by-field. The
       bare legacy key purges on access; only the latest requested
       owner resolves. */
    var CTCP_CONFIG_BASE_KEY = "onyx:ctcp-config";
    var CTCP_CONFIG_MAX_CHARS = 64 * 1024;
    var ctcpConfigPendingKey = null;
    function ctcpConfigOwnerKey(serverUrl, identity) {
      if (typeof serverUrl !== "string" || !serverUrl) return null;
      if (typeof identity !== "string" || !identity) return null;
      try {
        return CTCP_CONFIG_BASE_KEY + ":owner:" + encodeURIComponent(JSON.stringify([serverUrl, identity]));
      } catch (err) { return null; }
    }
    if (app.ports.ctcpConfigRequest) {
      app.ports.ctcpConfigRequest.subscribe(function (req) {
        var key = (req && ctcpConfigOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key || !app.ports.ctcpConfigLoaded) return;
        ctcpConfigPendingKey = key;
        try {
          if (typeof window !== "undefined" && window.localStorage) {
            window.localStorage.removeItem(CTCP_CONFIG_BASE_KEY);
          }
        } catch (err) { /* storage unavailable — non-fatal */ }
        var raw = null;
        try {
          if (typeof window !== "undefined" && window.localStorage) {
            raw = window.localStorage.getItem(key);
          }
        } catch (err) { raw = null; }
        if (ctcpConfigPendingKey !== key) return;
        ctcpConfigPendingKey = null;
        var payload = null;
        try {
          if (typeof raw === "string" && raw.length > 0 && raw.length <= CTCP_CONFIG_MAX_CHARS) {
            payload = JSON.parse(raw);
          }
        } catch (err) { payload = null; }
        try {
          app.ports.ctcpConfigLoaded.send(payload);
        } catch (err) { /* Elm tore down — non-fatal */ }
      });
    }
    /* CTCP TIME query reply (mirroring the oracle's
       `new Date().toString()` body): the clock lives ports-side, so
       Elm hands over the validated target and the bridge sends the
       NOTICE directly. The target is re-validated here (fail-closed);
       a closed socket drops the send like any other line. */
    if (app.ports.ctcpTimeReply) {
      app.ports.ctcpTimeReply.subscribe(function (req) {
        var to = req && req.to;
        if (typeof to !== "string" || !to || /[\s\x00-\x1f\x7f,]/.test(to) || to.length > 256 || to.charAt(0) === ":") return;
        try {
          socket.send("NOTICE " + to + " :\x01TIME " + new Date().toString() + "\x01");
        } catch (err) { /* socket gone — non-fatal */ }
      });
    }
    /* Guest-claim chip dismissal (`onyx:guest-claim-dismissed:owner:<owner>`,
       mirroring `GuestClaimPrompt.tsx`'s per-owner flag with legacy bare-key
       purge): the bridge stores the verbatim `"1"` marker and returns a
       boolean — Elm owns the visibility decision. Only the latest
       requested owner resolves so a stale load after an account or nick
       switch can never dismiss the new owner's chip. */
    var GUEST_CLAIM_DISMISS_KEY = "onyx:guest-claim-dismissed";
    var guestClaimDismissPendingKey = null;
    function guestClaimDismissOwnerKey(serverUrl, identity) {
      if (typeof serverUrl !== "string" || !serverUrl) return null;
      if (typeof identity !== "string" || !identity) return null;
      try {
        return GUEST_CLAIM_DISMISS_KEY + ":owner:" + encodeURIComponent(JSON.stringify([serverUrl, identity]));
      } catch (err) { return null; }
    }
    function purgeLegacyGuestClaimDismiss() {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        window.localStorage.removeItem(GUEST_CLAIM_DISMISS_KEY);
      } catch (err) { /* storage unavailable — non-fatal */ }
    }
    if (app.ports.guestClaimDismissSave) {
      app.ports.guestClaimDismissSave.subscribe(function (req) {
        var key = (req && guestClaimDismissOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key) return;
        try {
          if (typeof window === "undefined" || !window.localStorage) return;
          window.localStorage.removeItem(GUEST_CLAIM_DISMISS_KEY);
          window.localStorage.setItem(key, "1");
        } catch (err) { /* storage unavailable — non-fatal */ }
      });
    }
    if (app.ports.guestClaimDismissRequest) {
      app.ports.guestClaimDismissRequest.subscribe(function (req) {
        var key = (req && guestClaimDismissOwnerKey(req.serverUrl, req.identity)) || null;
        if (!key || !app.ports.guestClaimDismissLoaded) return;
        guestClaimDismissPendingKey = key;
        purgeLegacyGuestClaimDismiss();
        var dismissed = false;
        try {
          if (typeof window !== "undefined" && window.localStorage) {
            dismissed = window.localStorage.getItem(key) === "1";
          }
        } catch (err) { dismissed = false; }
        if (guestClaimDismissPendingKey !== key) return;
        guestClaimDismissPendingKey = null;
        try {
          app.ports.guestClaimDismissLoaded.send(dismissed);
        } catch (err) { /* Elm tore down — non-fatal */ }
      });
    }
    /* DM search-scope proof scans (mirroring `searchServerHistory`'s
       `privacyUnknown` arm): Elm withholds the query and asks for a
       proof; the verdict returns through `vaultDmPrivacyClassified`
       and the user retries. The query itself is never held here. */
    if (app.ports.vaultClassifyDm) {
      app.ports.vaultClassifyDm.subscribe(function (req) {
        var target = (req && req.target) || "";
        if (!target) return;
        classifyVaultDm(runtime, target, function (privacy) {
          try {
            if (app.ports.vaultDmPrivacyClassified) {
              app.ports.vaultDmPrivacyClassified.send({ target: target, privacy: privacy });
            }
          } catch (err) { /* port gone */ }
        });
      });
    }
    /* Desktop/sound alerts (mirroring browser.ts): the Notification
       renders silent with the app icon and focuses on click; the beep
       is the 880→660Hz sine envelope at the granted volume. Elm already
       decided desktop/sound, so the bridge only performs. */
    var notifyAudioCtx = null;
    function notifyPermissionNow() {
      if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
      try {
        return window.Notification.permission || "default";
      } catch (e) { return "default"; }
    }
    function playNotifyBeep(volume) {
      if (typeof window === "undefined") return;
      try {
        var Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) return;
        notifyAudioCtx = notifyAudioCtx || new Ctor();
        var ctx = notifyAudioCtx;
        var safeVolume = Math.max(0, Math.min(1, volume));
        var now = ctx.currentTime;
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.exponentialRampToValueAtTime(660, now + 0.12);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, safeVolume * 0.16), now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.18);
      } catch (e) { /* beep is best-effort */ }
    }
    if (app.ports.notifyAlert) {
      app.ports.notifyAlert.subscribe(function (req) {
        if (!req) return;
        if (req.sound) playNotifyBeep(typeof req.volume === "number" ? req.volume : 0.5);
        if (!req.desktop) return;
        if (notifyPermissionNow() !== "granted") return;
        try {
          var note = new window.Notification(req.title || "Onyx", {
            body: req.body || "",
            tag: req.tag || "onyx-alert",
            icon: "/icon-192.png",
            badge: "/icon-192.png",
            silent: true,
          });
          note.onclick = function () {
            try { window.focus(); } catch (e) {}
            try { note.close(); } catch (e) {}
          };
        } catch (e) { /* alert is best-effort */ }
      });
    }
    if (app.ports.offlineMemoNotice) {
      app.ports.offlineMemoNotice.subscribe(function (req) {
        if (!req || typeof window === "undefined") return;
        try {
          window.dispatchEvent(new CustomEvent("onyx:offlineMemo", {
            detail: { channel: req.channel, count: req.count, firstMsgId: req.firstMsgId },
          }));
        } catch (e) { /* memo notice is best-effort */ }
      });
    }
    if (app.ports.notifyPermissionRequest) {
      app.ports.notifyPermissionRequest.subscribe(function () {
        try {
          if (typeof window === "undefined" || !("Notification" in window)) {
            if (app.ports.notifyPermissionChanged) app.ports.notifyPermissionChanged.send("unsupported");
            return;
          }
          var result = window.Notification.requestPermission();
          var report = function (p) {
            if (app.ports.notifyPermissionChanged) app.ports.notifyPermissionChanged.send(p || "default");
          };
          if (result && typeof result.then === "function") result.then(report, function () { report("default"); });
          else report(notifyPermissionNow());
        } catch (e) { /* request is best-effort */ }
      });
    }
    /* Push the live permission in at wire time so Elm never decides
       desktop on a stale default. */
    try {
      if (app.ports.notifyPermissionChanged) app.ports.notifyPermissionChanged.send(notifyPermissionNow());
    } catch (e) { /* best-effort */ }
    /* Visibility/focus feed for the alert decision (inactive-only
       alerts mirror the oracle's pageVisible/appFocused inputs). */
    function sendVisibility() {
      try {
        if (!app.ports.visibilityChanged) return;
        var visible = typeof document === "undefined" ? true : document.visibilityState !== "hidden";
        var focused = true;
        try {
          if (typeof document !== "undefined" && typeof document.hasFocus === "function") focused = document.hasFocus();
        } catch (e) { focused = true; }
        app.ports.visibilityChanged.send({ visible: visible, focused: focused });
      } catch (e) { /* best-effort */ }
    }
    if (app.ports.visibilityChanged && typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", sendVisibility);
      try {
        window.addEventListener("focus", sendVisibility);
        window.addEventListener("blur", sendVisibility);
      } catch (e) { /* best-effort */ }
      sendVisibility();
    }
    /* Ctrl/Cmd+F message-search hotkey (mirroring AppShell
       handleMessageSearchHotkey guard-for-guard: `f` with ctrl or
       meta, no shift/alt, not composing, never behind a modal
       dialog. Only claim the key where the chat shell can open
       message search. */
    function isFindHotkey(e) {
      if (!e || e.defaultPrevented) return false;
      if (e.isComposing || e.keyCode === 229) return false;
      var key = typeof e.key === "string" ? e.key.toLowerCase() : "";
      if (key !== "f") return false;
      if (!(e.metaKey || e.ctrlKey)) return false;
      if (e.shiftKey || e.altKey) return false;
      try {
        if (typeof document === "undefined" || !document.querySelector
          || !document.querySelector(".onyx-shell")
          || document.querySelector('[role="dialog"][aria-modal="true"]')) return false;
      } catch (err) { return false; }
      return true;
    }
    if (app.ports.searchHotkey && typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("keydown", function (e) {
        if (isFindHotkey(e)) {
          try { e.preventDefault(); } catch (err) { /* best-effort */ }
          try { app.ports.searchHotkey.send(null); } catch (err) { /* best-effort */ }
          return;
        }
        if (!e || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
        var key = typeof e.key === "string" ? e.key : "";
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && key.toLowerCase() === "k") {
          var openModal = document.querySelector && document.querySelector('[role="dialog"][aria-modal="true"]');
          if (openModal && !(openModal.classList && openModal.classList.contains("onyx-quickswitch-panel"))) return;
          var qsBtn = document.querySelector && document.querySelector('[data-testid="quickswitch-toggle"]');
          if (qsBtn && document.querySelector(".onyx-shell")) {
            e.preventDefault();
            qsBtn.click();
          }
          return;
        }
        if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
          if (document.querySelector && document.querySelector('[role="dialog"][aria-modal="true"]')) return;
          var rows = document.querySelectorAll ? Array.prototype.slice.call(document.querySelectorAll(".onyx-rail-conversation")) : [];
          if (rows.length === 0) return;
          var idx = rows.findIndex(function (el) { return el.getAttribute("aria-current") === "true" || el.getAttribute("aria-current") === "page" || el.classList.contains("onyx-rail-active") || el.classList.contains("active"); });
          var next = idx < 0 ? 0 : (idx + (key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
          if (rows[next]) { e.preventDefault(); rows[next].click(); }
          return;
        }
        if (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown") {
          var target = e.target;
          var role = target && target.getAttribute ? target.getAttribute("role") : null;
          if (role !== "radio" && role !== "tab") return;
          var group = target.closest ? target.closest('[role="radiogroup"], [role="tablist"]') : null;
          if (!group) return;
          setTimeout(function () {
            try {
              var active = group.querySelector('[role="' + role + '"][aria-checked="true"], [role="' + role + '"][aria-selected="true"]');
              if (active && typeof active.focus === "function" && active !== document.activeElement) active.focus();
            } catch (_err) { /* best-effort */ }
          }, 0);
        }
      });
    }
    /* Shared modal focus (mirroring `createDialogFocus`): while a
       modal dialog is mounted the
       background is isolated and scroll-locked, Tab cycles inside the
       dialog, opening moves focus into it, and closing returns focus
       to the opener. A document stamp keeps re-wiring idempotent. */
    /* Menus: arrow keys move between items (role=menu / role=menuitem),
       Home/End jump, so the message menu is operable without a pointer. */
    (function installMenuKeys() {
      if (typeof document === "undefined" || !document) return;
      try {
        if (document.__onyxMenuKeys) return;
        document.__onyxMenuKeys = true;
        document.addEventListener("keydown", function (e) {
          if (!e || e.defaultPrevented || e.isComposing) return;
          var key = e.key;
          if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
          var active = document.activeElement;
          var menu = active && active.closest ? active.closest('[role="menu"]') : null;
          if (!menu) return;
          var items = Array.prototype.filter.call(menu.querySelectorAll('[role="menuitem"]'), function (el) {
            return !el.disabled && el.getAttribute("aria-hidden") !== "true" && el.offsetParent !== null;
          });
          if (items.length === 0) return;
          var index = items.indexOf(active);
          var next;
          if (key === "Home") next = 0;
          else if (key === "End") next = items.length - 1;
          else if (key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % items.length;
          else next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
          e.preventDefault();
          try { items[next].focus(); } catch (err) { /* best-effort */ }
        }, true);
      } catch (err) { /* no DOM events */ }
    })();
    (function installLightboxFocus() {
      if (typeof document === "undefined" || !document) return;
      try {
        if (document.__onyxLightboxFocus) return;
        document.__onyxLightboxFocus = true;
      } catch (err) { return; }
      var Mutation =
        (typeof MutationObserver !== "undefined" && MutationObserver)
        || (typeof window !== "undefined" && window && window.MutationObserver)
        || null;
      var activePanel = null;
      var returnTargets = new WeakMap();
      function panel() {
        try {
          var dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
          var top = null;
          var highest = -Infinity;
          Array.prototype.forEach.call(dialogs, function (dialog) {
            var layer = 0;
            for (var node = dialog; node && node !== document.body; node = node.parentElement) {
              var value = parseInt(window.getComputedStyle(node).zIndex, 10);
              if (!isNaN(value)) layer = Math.max(layer, value);
            }
            if (layer >= highest) { top = dialog; highest = layer; }
          });
          return top;
        } catch (err) { return null; }
      }
      function focusables(root) {
        var nodes;
        try {
          nodes = root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        } catch (err) { return []; }
        return Array.prototype.filter.call(nodes, function (el) {
          try {
            return !el.disabled && el.getAttribute("aria-hidden") !== "true" && el.tabIndex >= 0;
          } catch (err) { return false; }
        });
      }
      function trapTab(e) {
        var root = panel();
        if (!root) return;
        if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape") {
          /* Close the selected visual layer through its typed Elm button
             action, rather than a competing page-level priority list. */
          var close = root.querySelector('button[data-dialog-close], button[aria-label^="Close"], button[aria-label^="Cancel"]');
          if (close) {
            e.preventDefault();
            e.stopPropagation();
            if (!close.disabled) close.click();
            return;
          }
        }
        if (e.key !== "Tab") return;
        var scope = root.parentNode || root;
        try {
          if (e.target !== root && !(scope.contains && scope.contains(e.target))) return;
        } catch (err) { return; }
        var items = focusables(root);
        if (items.length === 0) {
          try { e.preventDefault(); } catch (err) { /* best-effort */ }
          return;
        }
        var first = items[0];
        var last = items[items.length - 1];
        var active;
        try { active = document.activeElement; } catch (err) { active = null; }
        var onFirst = active === first || active === root;
        try {
          if (e.shiftKey && (onFirst || !(scope.contains && scope.contains(active)))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && active === last) {
            e.preventDefault();
            first.focus();
          }
        } catch (err) { /* best-effort */ }
      }
      try {
        document.addEventListener("keydown", trapTab, true);
      } catch (err) { /* no DOM events */ }
      if (!Mutation) return;
      var lockedOverflow = null;
      var isolated = [];
      function isolate() {
        // Hide the dialog's siblings from assistive tech while it is
        // mounted (mirroring the oracle background isolation); the
        // lightbox container itself stays exposed.
        release();
        var host;
        try {
          var root = panel();
          host = root && (root.parentNode || root);
        } catch (err) { host = null; }
        var body;
        try { body = document.body; } catch (err) { body = null; }
        if (!host || !body) return;
        try { lockedOverflow = body.style.overflow || ""; } catch (err) { lockedOverflow = ""; }
        try { body.style.overflow = "hidden"; } catch (err) { /* best-effort */ }
        /* Isolate siblings along the full ancestor path. Elm mounts
           sheets inside #app, so body-only isolation leaves chat exposed. */
        var current = host;
        while (current && current !== body) {
          var parent = current.parentElement;
          if (!parent) break;
          Array.prototype.forEach.call(parent.children, function (child) {
            if (child === current) return;
            try {
              isolated.push({ node: child, hidden: child.getAttribute("aria-hidden"), inert: child.inert });
              child.setAttribute("aria-hidden", "true");
              child.inert = true;
            } catch (err) { /* best-effort */ }
          });
          current = parent;
        }
      }
      function release() {
        var body;
        try { body = document.body; } catch (err) { body = null; }
        if (body && lockedOverflow !== null) {
          try { body.style.overflow = lockedOverflow; } catch (err) { /* best-effort */ }
          lockedOverflow = null;
        }
        while (isolated.length > 0) {
          var entry = isolated.pop();
          try {
            if (entry.hidden === null) entry.node.removeAttribute("aria-hidden");
            else entry.node.setAttribute("aria-hidden", entry.hidden);
            if (entry.inert === undefined) delete entry.node.inert;
            else entry.node.inert = entry.inert;
          } catch (err) { /* best-effort */ }
        }
      }
      function settle() {
        var root = panel();
        if (root === activePanel) return;
        var previous = activePanel;
        var back = previous ? returnTargets.get(previous) : null;
        var closing = previous && !previous.isConnected;
        release();
        activePanel = root;
        if (root) {
          try {
            if (!returnTargets.has(root)) {
              var opener = root.__onyxReturnFocus || document.activeElement || null;
              if (opener && root.contains && root.contains(opener)) opener = null;
              /* A dialog opened from inside a closing one (the You doors)
                 inherits that dialog's opener, so focus returns to the
                 control the person started from. */
              if (closing && back && back.isConnected
                && (!opener || opener === document.body || !opener.isConnected)) opener = back;
              returnTargets.set(root, opener);
            }
            if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
          } catch (err) { /* best-effort */ }
          var alreadyInside;
          try {
            alreadyInside = !!(document.activeElement && root.contains && root.contains(document.activeElement));
          } catch (err) { alreadyInside = false; }
          if (!alreadyInside) {
            var destination = closing && back && root.contains(back) ? back : root;
            try { destination.focus({ preventScroll: true }); } catch (err) {
              try { destination.focus(); } catch (ignored) { /* best-effort */ }
            }
          }
          /* Focus must leave the opener before its ancestry is hidden. */
          isolate();
        } else if (back) {
          try {
            if (back.isConnected) back.focus({ preventScroll: true });
          } catch (err) {
            try { if (back.isConnected) back.focus(); } catch (ignored) { /* best-effort */ }
          }
        }
      }
      try {
        var observer = new Mutation(function () { settle(); });
        observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
      } catch (err) { /* observation unavailable */ }
    })();
    /* Device vault retention policy: the stored JSON is replayed to Elm
       sanitized; saves are acknowledged as session-only (see below). */
    function sendRetentionPolicy() {
      if (!app.ports.retentionPolicyLoaded) return;
      var policy = readRetentionPolicy();
      try { app.ports.retentionPolicyLoaded.send(policy); } catch (err) { /* port gone */ }
    }
    if (app.ports.retentionPolicyRequest) {
      app.ports.retentionPolicyRequest.subscribe(function () { sendRetentionPolicy(); });
      sendRetentionPolicy();
    }
    if (app.ports.retentionPolicySave) {
      /* The private runtime's owner-scoped store applies its own policy;
         this port never rewrites or prunes a vault. */
      app.ports.retentionPolicySave.subscribe(function () {
        if (app.ports.retentionPolicyApplied) {
          try { app.ports.retentionPolicyApplied.send({ saved: false, pruned: false }); } catch (err) { /* port gone */ }
        }
      });
    }
    if (app.ports.appearanceStoreSceneMotion) {
      app.ports.appearanceStoreSceneMotion.subscribe(function (req) {
        if (req && typeof req.value === "string") writeSlot("onyx:scene-motion", req.value);
      });
    }
    if (app.ports.appearanceStoreTheme) {
      app.ports.appearanceStoreTheme.subscribe(function (req) {
        if (req && typeof req.id === "string") writeSlot("onyx:theme", req.id);
      });
    }
    if (app.ports.appearanceStoreBackground) {
      app.ports.appearanceStoreBackground.subscribe(function (req) {
        if (req && typeof req.id === "string") writeSlot("onyx:bg", req.id);
      });
    }
    var applyAppearanceSeenTokens = [];
    if (app.ports.appearanceApply) {
      app.ports.appearanceApply.subscribe(function (req) {
        try {
          if (!req || typeof document === "undefined") return;
          var root = document.documentElement;
          if (!root || !root.dataset) return;
          root.dataset.density = req.density;
          root.dataset.fontScale = req.fontScale;
          root.dataset.hideEvents = String(!!req.hideEvents);
          root.dataset.width = req.width;
          root.dataset.reader = String(!!req.reader);
          root.dataset.reduceMotion = String(!!req.reduceMotion);
          root.dataset.reduceTransparency = String(!!req.reduceTransparency);
          root.dataset.highContrast = String(!!req.highContrast);
          root.dataset.experienceMode = req.experienceMode;
          if (typeof req.dataTheme === "string" && req.dataTheme) {
            root.setAttribute("data-theme", req.dataTheme);
          }
          if (typeof req.scheme === "string" && req.scheme) {
            root.style.setProperty("color-scheme", req.scheme);
          } else {
            /* "Match device": no pinned scheme; the stylesheet follows
               prefers-color-scheme. */
            root.style.removeProperty("color-scheme");
          }
          /* Full token-var commit (mirroring applyThemeToDom): the Elm
             fold always sends the complete resolved map, so vars absent
             from this commit but set by the previous one are removed —
             no stale session override survives a reset or base switch. */
          try {
            var seen = {};
            var pairs = (req && Array.isArray(req.tokens)) ? req.tokens : [];
            root.dataset.themeCustom = pairs.length > 0 ? "true" : "false";
            for (var i = 0; i < pairs.length; i++) {
              var pair = pairs[i];
              if (!Array.isArray(pair) || typeof pair[0] !== "string") continue;
              var prop = pair[0];
              if (prop.slice(0, 2) !== "--") continue;
              seen[prop] = true;
              if (typeof pair[1] === "string" && pair[1]) {
                root.style.setProperty(prop, pair[1]);
              } else {
                root.style.removeProperty(prop);
              }
            }
            var prev = applyAppearanceSeenTokens;
            for (var j = 0; j < prev.length; j++) {
              if (!Object.prototype.hasOwnProperty.call(seen, prev[j])) {
                root.style.removeProperty(prev[j]);
              }
            }
            applyAppearanceSeenTokens = Object.keys(seen);
          } catch (err) { /* token commit is best-effort; the browser ignores invalid values */ }
        } catch (err) { /* DOM application is best-effort */ }
      });
    }
    /* Theme Studio share link (mirroring handleShare): the Elm fold
       owns validation and the code; ports-side only prefixes the
       origin and works the clipboard, echoing through the shared
       clipboard result channel. */
    if (app.ports.studioShareCopy) {
      app.ports.studioShareCopy.subscribe(function (req) {
        var code = req && typeof req.code === "string" ? req.code : "";
        var origin = "";
        try {
          if (typeof window !== "undefined" && window.location && typeof window.location.origin === "string") {
            origin = window.location.origin;
          }
        } catch (err) { /* origin stays empty; the copy still carries the code */ }
        copyTextToClipboard(origin + "?theme=" + code).then(function (ok) {
          try { app.ports.clipboardResult.send({ tag: "ts:share", ok: !!ok }); } catch (err) { /* port gone */ }
        });
      });
    }
    /* Studio import prompts (mirroring handleImportSeed/handleImport):
       blocking prompt text matches the oracle; cancel/empty yields
       null so Elm stays silent. */
    if (app.ports.studioPromptRequest) {
      app.ports.studioPromptRequest.subscribe(function (req) {
        var kind = req && typeof req.kind === "string" ? req.kind : "";
        var message = kind === "seed"
          ? "Paste an Onyx theme-seed JSON to import:"
          : "Paste an Onyx theme JSON blob to import:";
        var text = null;
        try {
          if (typeof window !== "undefined" && typeof window.prompt === "function") {
            text = window.prompt(message, "");
          }
        } catch (err) { text = null; }
        try { app.ports.studioPromptResult.send({ kind: kind, text: text }); } catch (err) { /* port gone */ }
      });
    }
    /* Screen colour sampling (mirroring pickScreenColor): feature
       detection never constructs; open() runs on the click's message
       turn so the browser keeps the user gesture. */
    if (app.ports.studioEyeDropperRequest) {
      app.ports.studioEyeDropperRequest.subscribe(function () {
        var done = function (state, detail, hex) {
          /* sRGBHex arrives untrusted; a non-string must not break the
             port contract (a stuck busy button) — Elm re-validates. */
          var safeHex = (typeof hex === "string") ? hex : "";
          try { app.ports.studioEyeDropperResult.send({ state: state, detail: detail, hex: safeHex }); } catch (err) { /* port gone */ }
        };
        try {
          var Ctor = (typeof window !== "undefined" && typeof window.EyeDropper === "function") ? window.EyeDropper : null;
          if (!Ctor) {
            done("unsupported", "Screen colour sampling is unavailable. Use the accent colour control instead.");
            return;
          }
          var picker = new Ctor();
          Promise.resolve(picker.open()).then(function (result) {
            var hex = (result && typeof result === "object") ? result.sRGBHex : undefined;
            done("selected", "", hex);
          }, function (error) {
            if (error && typeof error === "object" && error.name === "AbortError") {
              done("cancelled", "Screen colour sampling cancelled. The accent seed was not changed.");
            } else {
              done("failed", "Screen colour sampling failed. Use the accent colour control instead.");
            }
          });
        } catch (err) {
          done("failed", "Screen colour sampling failed. Use the accent colour control instead.");
        }
      });
    }
    /* Boot share-link cleanup (mirroring stripShareParam): drop the
       one-time ?theme= param without navigating. */
    if (app.ports.studioStripShareParam) {
      app.ports.studioStripShareParam.subscribe(function () {
        try {
          if (typeof window === "undefined" || !window.location || typeof window.history !== "object" || typeof window.history.replaceState !== "function") return;
          var params = new URLSearchParams(window.location.search);
          if (!params.has("theme")) return;
          params.delete("theme");
          var query = params.toString();
          var next = window.location.pathname + (query ? "?" + query : "") + (window.location.hash || "");
          window.history.replaceState(window.history.state, "", next);
        } catch (err) { /* address-bar rewrite is a nicety, never fatal */ }
      });
    }
    if (app.ports.backgroundPreviewRequest) {
      var backgroundPreviewTimer = null;
      var clearBackgroundPreviewTimer = function () {
        if (backgroundPreviewTimer !== null) {
          try { clearTimeout(backgroundPreviewTimer); } catch (err) {}
          backgroundPreviewTimer = null;
        }
      };
      app.ports.backgroundPreviewRequest.subscribe(function (req) {
        clearBackgroundPreviewTimer();
        var id = req && typeof req.id === "string" ? req.id : "";
        if (!id) {
          try { app.ports.appearancePreviewed.send({ id: "" }); } catch (err) {}
          return;
        }
        backgroundPreviewTimer = setTimeout(function () {
          backgroundPreviewTimer = null;
          try { app.ports.appearancePreviewed.send({ id: id }); } catch (err) {}
        }, 160);
      });
    }

    /* Shareable stats query state, mirroring the route's
       history.replaceState mutations (room/compare/window): the URL
       updates without navigating, so no fetch loop follows. */
    if (app.ports.historyReplace) {
      app.ports.historyReplace.subscribe(function (url) {
        try {
          if (typeof url === "string" && url && typeof window !== "undefined" && window.history && typeof window.history.replaceState === "function") {
            window.history.replaceState(null, "", url);
          }
        } catch (err) { /* jsdom / sandboxed documents may reject URL mutation */ }
      });
    }

    // Reveal only the current conversation after Elm's render. Row ids are
    // compared as data values; no network-provided selector is constructed.
    if (app.ports.threadReveal) {
      var threadRevealGeneration = 0;
      var followedPane = null;
      var followingTail = true;
      var lastFollowProjection = "";
      var pendingFollowFrame = null;
      var lastAutomaticFollow = null;
      var atReversedTail = false;
      var readerAnchor = null;
      var readerResizeObserver = null;
      var observedReaderThread = null;
      var lastReaderRestore = null;
      var overflowAnchorOverride = null;
      // While this bridge owns the scroll position, native anchoring can
      // compete with either tail-follow or the saved message position.
      function restoreOverflowAnchor(pane) {
        var override = overflowAnchorOverride;
        if (!override || override.pane !== pane) return;
        if (override.value) pane.style.setProperty("overflow-anchor", override.value, override.priority);
        else pane.style.removeProperty("overflow-anchor");
        overflowAnchorOverride = null;
      }
      function syncOverflowAnchor() {
        if (!followedPane) return;
        if (!followingTail && !readerAnchor) {
          restoreOverflowAnchor(followedPane);
          return;
        }
        if (!overflowAnchorOverride || overflowAnchorOverride.pane !== followedPane) {
          if (overflowAnchorOverride) restoreOverflowAnchor(overflowAnchorOverride.pane);
          overflowAnchorOverride = {
            pane: followedPane,
            value: followedPane.style.getPropertyValue("overflow-anchor"),
            priority: followedPane.style.getPropertyPriority("overflow-anchor")
          };
        }
        if (followedPane.style.getPropertyValue("overflow-anchor") !== "none") {
          followedPane.style.setProperty("overflow-anchor", "none");
        }
      }
      function isReversed(pane) {
        return window.getComputedStyle(pane).flexDirection === "column-reverse";
      }
      function tailPosition(pane, reversed) {
        return reversed ? 0 : Math.max(0, pane.scrollHeight - pane.clientHeight);
      }
      function scrollToTail(pane, generation) {
        var reversed = isReversed(pane);
        pane.scrollTop = tailPosition(pane, reversed);
        var top = pane.scrollTop;
        atReversedTail = reversed && top === 0;
        lastAutomaticFollow = { pane: pane, top: top, generation: generation };
      }
      function captureReaderAnchor(pane) {
        var thread = pane.querySelector(".onyx-thread");
        if (!thread) return null;
        var rows = thread.children;
        var viewport = pane.getBoundingClientRect();
        var low = 0;
        var high = rows.length;
        // Children are chronological and laid out top to bottom, even when
        // the containing pane's scroll origin is at the bottom.
        while (low < high) {
          var mid = Math.floor((low + high) / 2);
          if (rows[mid].getBoundingClientRect().bottom <= viewport.top) low = mid + 1;
          else high = mid;
        }
        var visible = [];
        for (var index = low; index < rows.length && visible.length < 3; index++) {
          var row = rows[index];
          var bounds = row.getBoundingClientRect();
          if (bounds.top >= viewport.bottom) break;
          var id = row.getAttribute("data-message-id");
          if (id !== null) visible.push({ row: row, id: id, offset: bounds.top - viewport.top });
        }
        return visible.length > 0 ? {
          pane: pane,
          target: pane.getAttribute("data-conversation"),
          rows: visible
        } : null;
      }
      function setReaderAnchor(anchor) {
        readerAnchor = anchor;
        var thread = anchor ? anchor.rows[0].row.parentElement : null;
        if (thread === observedReaderThread || typeof window.ResizeObserver !== "function") return;
        if (readerResizeObserver) readerResizeObserver.disconnect();
        observedReaderThread = thread;
        if (!thread) return;
        // Media can resize a row, and the composer can resize the pane,
        // without a child-list mutation. Watch only while reading earlier.
        if (!readerResizeObserver) readerResizeObserver = new window.ResizeObserver(followTranscript);
        readerResizeObserver.observe(thread);
        readerResizeObserver.observe(anchor.pane);
      }
      function restoreReaderPosition(pane) {
        if (!readerAnchor) return;
        if (readerAnchor.pane !== pane || readerAnchor.target !== pane.getAttribute("data-conversation")) {
          setReaderAnchor(null);
          lastReaderRestore = null;
          syncOverflowAnchor();
          return;
        }
        var thread = pane.querySelector(".onyx-thread");
        var anchor = readerAnchor.rows.find(function (entry) {
          return thread && entry.row.parentElement === thread
            && entry.row.getAttribute("data-message-id") === entry.id;
        });
        if (!anchor) {
          // A history window can retire all of the saved rows.
          setReaderAnchor(captureReaderAnchor(pane));
          syncOverflowAnchor();
          return;
        }
        var delta = anchor.row.getBoundingClientRect().top - pane.getBoundingClientRect().top - anchor.offset;
        if (Math.abs(delta) < 1) return;
        var before = pane.scrollTop;
        pane.scrollTop = before + delta;
        var top = pane.scrollTop;
        if (top !== before) lastReaderRestore = { pane: pane, top: top };
      }
      function publishFollowState() {
        if (!followedPane || !app.ports.threadFollowState) return;
        var target = followedPane.getAttribute("data-conversation") || "";
        var projection = target + "|" + followingTail;
        if (projection === lastFollowProjection) return;
        lastFollowProjection = projection;
        app.ports.threadFollowState.send({ target: target, following: followingTail });
      }
      /* Hide the "New messages" jump pill while the unread divider is
         already on screen; the pane carries the state for CSS. */
      function syncUnreadJump(pane) {
        if (!pane || typeof pane.querySelector !== "function") return;
        var divider = pane.querySelector(".onyx-unread-divider");
        var visible = false;
        if (divider && typeof divider.getBoundingClientRect === "function") {
          var d = divider.getBoundingClientRect();
          var p = pane.getBoundingClientRect();
          visible = d.bottom > p.top && d.top < p.bottom;
        }
        if (visible !== pane.hasAttribute("data-unread-visible")) {
          pane.toggleAttribute("data-unread-visible", visible);
        }
      }
      function rememberTail() {
        syncUnreadJump(followedPane);
        if (lastReaderRestore && lastReaderRestore.pane === followedPane
          && followedPane.scrollTop === lastReaderRestore.top) {
          lastReaderRestore = null;
          return;
        }
        lastReaderRestore = null;
        var pending = pendingFollowFrame;
        var automatic = lastAutomaticFollow;
        if (followingTail && followedPane && pending && automatic
          && pending.pane === followedPane
          && pending.generation === threadRevealGeneration
          && automatic.pane === followedPane
          && automatic.generation === pending.generation
          && followedPane.scrollTop === automatic.top) return;
        lastAutomaticFollow = null;
        atReversedTail = false;
        if (followedPane) {
          var top = followedPane.scrollTop;
          var reversed = isReversed(followedPane);
          followingTail = Math.abs(top - tailPosition(followedPane, reversed)) < 64;
          atReversedTail = reversed && top === 0;
          setReaderAnchor(!followingTail && (reversed || readerAnchor) ? captureReaderAnchor(followedPane) : null);
        }
        syncOverflowAnchor();
        publishFollowState();
      }
      function followTranscript() {
        var pane = document.querySelector(".onyx-thread-pane");
        if (pane !== followedPane) {
          if (followedPane) {
            followedPane.removeEventListener("scroll", rememberTail);
            restoreOverflowAnchor(followedPane);
          }
          followedPane = pane;
          followingTail = true;
          lastAutomaticFollow = null;
          atReversedTail = false;
          setReaderAnchor(null);
          lastReaderRestore = null;
          if (pane) pane.addEventListener("scroll", rememberTail, { passive: true });
        }
        syncOverflowAnchor();
        publishFollowState();
        if (!pane) return;
        var generation = threadRevealGeneration;
        // Wait for the frame before reading geometry. A burst of mutations
        // needs only one unread-visibility check and at most one tail scroll.
        if (pendingFollowFrame
          && pendingFollowFrame.pane === pane
          && pendingFollowFrame.generation === generation) return;
        var scheduledFollow = { pane: pane, generation: generation };
        pendingFollowFrame = scheduledFollow;
        window.requestAnimationFrame(function () {
          if (pendingFollowFrame === scheduledFollow) pendingFollowFrame = null;
          if (pane !== followedPane || !pane.isConnected) return;
          if (generation === threadRevealGeneration) {
            // In a reversed pane already at zero, new content needs no scroll.
            if (followingTail && !atReversedTail) scrollToTail(pane, generation);
            else if (!followingTail) restoreReaderPosition(pane);
          }
          syncUnreadJump(pane);
        });
      }
      if (typeof window !== "undefined" && typeof document !== "undefined" && window.MutationObserver && window.requestAnimationFrame) {
        new window.MutationObserver(followTranscript).observe(document.body, { childList: true, subtree: true });
        window.addEventListener("resize", function () {
          atReversedTail = false;
          followTranscript();
        });
        followTranscript();
      }

      app.ports.threadReveal.subscribe(function (req) {
        if (!req || typeof req.target !== "string" || !/^(latest|earlier|row|search|unread)$/.test(req.mode)) return;
        var generation = ++threadRevealGeneration;
        lastAutomaticFollow = null;
        atReversedTail = false;
        function reveal() {
          if (generation !== threadRevealGeneration || typeof document === "undefined") return;
          var pane = document.querySelector(".onyx-thread-pane");
          if (!pane || pane.getAttribute("data-conversation") !== req.target) return;
          if (req.mode === "latest") {
            setReaderAnchor(null);
            lastReaderRestore = null;
            followingTail = true;
            syncOverflowAnchor();
            scrollToTail(pane, generation);
            publishFollowState();
            return;
          }
          lastAutomaticFollow = null;
          var rows = pane.querySelectorAll("[data-message-id]");
          var row = req.mode === "unread" ? pane.querySelector(".onyx-unread-divider")
            : req.mode === "earlier" ? rows[0] : Array.prototype.find.call(rows, function (item) {
            return item.getAttribute("data-message-id") === req.rowId;
          });
          if (!row || (req.mode === "search" && !row.classList.contains("onyx-message-search-current"))) return;
          setReaderAnchor(null);
          lastReaderRestore = null;
          var bounds = pane.getBoundingClientRect();
          var offset = req.mode === "unread" ? Math.min(72, (bounds.bottom - bounds.top) / 4) : 12;
          pane.scrollTop += row.getBoundingClientRect().top - bounds.top - offset;
          if (req.mode !== "search" && typeof row.focus === "function") row.focus({ preventScroll: true });
          rememberTail();
        }
        var raf = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame.bind(window) : function (callback) { setTimeout(callback, 0); };
        raf(function () { raf(reveal); });
      });
    }

    /* User-activated reveal of the stats room inspector (mirroring
       revealStatsInspector): scroll + focus, never on initial load —
       Elm only sends this after an Inspect click. */
    if (app.ports.statsRevealInspector) {
      app.ports.statsRevealInspector.subscribe(function () {
        try {
          if (typeof document === "undefined") return;
          var target = document.getElementById("stats-room-inspector");
          if (!target) return;
          var reduce = false;
          try {
            reduce = typeof window !== "undefined" && typeof window.matchMedia === "function"
              && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          } catch (err) { /* motion query unavailable */ }
          if (typeof target.scrollIntoView === "function") {
            target.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
          }
          if (typeof target.focus === "function") {
            target.focus({ preventScroll: true });
          }
        } catch (err) { /* inspector reveal is best-effort */ }
      });
    }

    /* Forum-card focus handoff (mirroring `openTopic`: the forum card
       disappears with the forum projection, so focus moves to the
       now-active filter chip instead of falling back to the document
       body. The port runs after Elm renders, like the oracle
       `queueMicrotask`; missing chips (stale emits) no-op. */
    if (app.ports.topicChipFocus) {
      app.ports.topicChipFocus.subscribe(function () {
        try {
          if (typeof document === "undefined" || typeof document.querySelector !== "function") return;
          var chip = document.querySelector(".topic-filter-bar .topic-chip.is-active");
          if (!chip) return;
          if (typeof chip.focus === "function") {
            try {
              chip.focus({ preventScroll: true });
            } catch (err) {
              chip.focus();
            }
          }
        } catch (err) { /* focus handoff is best-effort */ }
      });
    }

    if (app.ports.httpFetch) {
      app.ports.httpFetch.subscribe(function (req) {
        var key = req && typeof req.key === "string" ? req.key : "";
        var url = req && typeof req.url === "string" ? req.url : "";
        if (!key || !url) return;
        fetchPublicFeed(url).then(function (result) {
          try {
            app.ports.httpResult.send({ key: key, ok: !!result.ok, status: result.status | 0, body: result.body || "" });
          } catch (err) { /* port gone */ }
        });
      });
    }

    /* First-room plan progress, mirroring lib/guides/progress: the
       `onyx:guides-progress-v1` slot holds a JSON id array; reads
       send it raw (Elm allowlists element-wise) and writes store the
       Elm-filtered list. Unusable storage degrades to empty, never
       an exception — the guide stays usable. */
    var GUIDE_PROGRESS_KEY = "onyx:guides-progress-v1";
    function readGuideProgress() {
      try {
        if (typeof window === "undefined" || !window.localStorage) return [];
        var raw = window.localStorage.getItem(GUIDE_PROGRESS_KEY);
        var parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch (err) {
        return [];
      }
    }
    if (app.ports.guidesProgressRequest) {
      app.ports.guidesProgressRequest.subscribe(function () {
        try { app.ports.guidesProgressLoaded.send(readGuideProgress()); } catch (err) { /* port gone */ }
      });
    }
    if (app.ports.guidesProgressStore) {
      app.ports.guidesProgressStore.subscribe(function (ids) {
        try {
          if (typeof window !== "undefined" && window.localStorage) {
            var safe = Array.isArray(ids) ? ids.filter(function (id) { return typeof id === "string"; }) : [];
            window.localStorage.setItem(GUIDE_PROGRESS_KEY, JSON.stringify(safe));
          }
        } catch (err) { /* private browsing or quota policy; guide stays usable */ }
      });
    }

    /* Local report receipts, mirroring lib/people/personReportReceipt:
       no server inbox — a copy of the drafted note, kept on this device
       under the Elm-computed owner-scoped key so one account's receipts
       are never claimed by another. Newest first, capped at 20 rows;
       an oversized or unreadable journal degrades to a fresh write. */
    var PERSON_REPORT_RECEIPTS_MAX = 20;
    var PERSON_REPORT_RECEIPTS_CHARS = 64 * 1024;
    function sanitizePersonTokenJs(value, max) {
      if (typeof value !== "string") return "";
      return value.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, max);
    }
    function sanitizePersonMultilineJs(value, max) {
      if (typeof value !== "string") return "";
      return value.replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "").trim().slice(0, max);
    }
    function readPersonReportReceipts(store, key) {
      try {
        var raw = store.getItem(key);
        if (!raw || raw.length > PERSON_REPORT_RECEIPTS_CHARS) return [];
        var parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        var out = [];
        for (var i = 0; i < parsed.length && out.length < PERSON_REPORT_RECEIPTS_MAX; i++) {
          var row = parsed[i];
          if (!row || typeof row.id !== "string" || typeof row.at !== "number" || !isFinite(row.at)) continue;
          if (typeof row.nick !== "string" || typeof row.reason !== "string" || typeof row.draft !== "string") continue;
          var draft = sanitizePersonMultilineJs(row.draft, 2000);
          if (!draft) continue;
          out.push({
            id: sanitizePersonTokenJs(row.id, 64),
            at: row.at,
            nick: sanitizePersonTokenJs(row.nick, 128),
            reason: sanitizePersonTokenJs(row.reason, 32),
            draft: draft,
          });
        }
        return out;
      } catch (err) { return []; }
    }
    /* Private identity journals, mirroring lib/identityOverrides:
       owner-scoped keys computed in Elm; every read purges the legacy
       ownerless journals first so an upgrade never claims another
       account's names. Raw journal values pass through untouched —
       all validation stays in Elm (`IdentityOverrides.parse*`); an
       unreadable journal lands empty. */
    var IDENTITY_OVERRIDE_BASE_KEYS = ["onyx:soft-ignore", "onyx:nick-colors", "onyx:display-names"];
    var IDENTITY_OVERRIDE_CHARS = 256 * 1024;
    function purgeLegacyIdentityOverridesJs(store) {
      try {
        for (var i = 0; i < IDENTITY_OVERRIDE_BASE_KEYS.length; i++) {
          store.removeItem(IDENTITY_OVERRIDE_BASE_KEYS[i]);
        }
      } catch (err) { /* private browsing or quota policy; journals stay usable */ }
    }
    function readIdentityJournalJs(store, key, fallback) {
      try {
        if (!store || typeof key !== "string" || !key) return fallback;
        var raw = store.getItem(key);
        if (!raw || raw.length > IDENTITY_OVERRIDE_CHARS) return fallback;
        return JSON.parse(raw);
      } catch (err) { return fallback; }
    }
    if (app.ports.identityOverridesRequest) {
      app.ports.identityOverridesRequest.subscribe(function (req) {
        function send(payload) {
          if (!app.ports.identityOverridesLoaded) return;
          try { app.ports.identityOverridesLoaded.send(payload); } catch (err) {}
        }
        try {
          var store = (typeof window !== "undefined" && window.localStorage) ? window.localStorage : null;
          if (store) purgeLegacyIdentityOverridesJs(store);
          var keys = req || {};
          send({
            softIgnore: readIdentityJournalJs(store, keys.softIgnoreKey, []),
            nickColors: readIdentityJournalJs(store, keys.nickColorsKey, {}),
            displayNames: readIdentityJournalJs(store, keys.displayNamesKey, {}),
          });
        } catch (err) {
          send({ softIgnore: [], nickColors: {}, displayNames: {} });
        }
      });
    }
    /* Private identity journal saves (mirroring the `save*List` actions:
       Elm owns normalization/encoding, so the bridge only writes the
       provided journal slots — untouched journals ride as missing and
       stay stored — purges the legacy ownerless journals first, drops
       over-cap payloads, and removes (rather than stores) emptied
       journals, exactly like the oracle empty-save path. A failed
       write leaves storage untouched; Elm already holds the new
       state, matching every other fire-and-forget journal save. */
    if (app.ports.identityOverridesSave) {
      app.ports.identityOverridesSave.subscribe(function (req) {
        try {
          var store = (typeof window !== "undefined" && window.localStorage) ? window.localStorage : null;
          if (store) purgeLegacyIdentityOverridesJs(store);
          if (!store || !req) return;
          var pairs = [
            [req.softIgnoreKey, req.softIgnore],
            [req.nickColorsKey, req.nickColors],
            [req.displayNamesKey, req.displayNames],
          ];
          for (var i = 0; i < pairs.length; i++) {
            var key = pairs[i][0];
            var journal = pairs[i][1];
            if (typeof key !== "string" || !key) continue;
            if (typeof journal !== "string" || journal.length > IDENTITY_OVERRIDE_CHARS) continue;
            if (journal === "[]" || journal === "{}") store.removeItem(key);
            else store.setItem(key, journal);
          }
        } catch (err) { /* private browsing or quota policy — non-fatal */ }
      });
    }
    if (app.ports.personReportReceiptSave) {
      app.ports.personReportReceiptSave.subscribe(function (req) {
        try {
          var store = (typeof window !== "undefined" && window.localStorage) ? window.localStorage : null;
          if (!store || !req || typeof req.key !== "string" || !req.key) return;
          var next = {
            id: "report-" + Date.now().toString(36),
            at: Date.now(),
            nick: sanitizePersonTokenJs(req.nick, 128),
            reason: sanitizePersonTokenJs(req.reason, 32),
            draft: sanitizePersonMultilineJs(req.draft, 2000),
          };
          if (!next.nick || !next.draft) return;
          var receipts = [next].concat(readPersonReportReceipts(store, req.key)).slice(0, PERSON_REPORT_RECEIPTS_MAX);
          store.setItem(req.key, JSON.stringify(receipts));
        } catch (err) { /* private browsing or quota policy; the draft handoff already landed */ }
      });
    }

  var reclaimTimers = createReclaimTimers(app);
    if (app.ports.reclaimTimerStart) {
      app.ports.reclaimTimerStart.subscribe(function (req) {
        reclaimTimers.start(req && req.stage);
      });
    }
    if (app.ports.reclaimTimersClear) {
      app.ports.reclaimTimersClear.subscribe(function () {
        reclaimTimers.clear();
      });
    }

    /* SASL credentials are read from the DOM only at the private boundary.
       Elm carries the account name and capability state, never the password. */
    if (app.ports.saslStoreCredentials) {
      app.ports.saslStoreCredentials.subscribe(function (req) {
        var passwordInput = document.getElementById("sasl-password");
        var password = passwordInput && typeof passwordInput.value === "string" ? passwordInput.value : "";
        if (passwordInput) passwordInput.value = "";
        sasl.setCredentials(req && req.account, password, req && req.hasClientCert);
      });
    }
    if (app.ports.saslRespond) {
      app.ports.saslRespond.subscribe(function (req) {
        var mech = req && req.mech;
        var nick = req && req.nick;
        var param = req && req.param;
        var saslContext = runtime && typeof runtime.captureSaslContext === "function"
          ? runtime.captureSaslContext()
          : null;
        var sendPrivateSasl = function (payload) {
          if (!saslContext || !runtime || typeof runtime.sendSaslPayload !== "function"
            || typeof runtime.isSaslContextCurrent !== "function"
            || !runtime.isSaslContextCurrent(saslContext)) return null;
          return runtime.sendSaslPayload(payload, saslContext);
        };
        if (mech === "PLAIN") {
          var blob = sasl.plainPayload(nick);
          if (blob === null) {
            app.ports.saslFailed.send({ reason: "SASL authentication failed: no password held" });
          } else {
            var admission = sendPrivateSasl(blob);
            if (admission && admission.kind !== "transport-admitted" && runtime.isSaslContextCurrent(saslContext)) app.ports.saslFailed.send({ reason: "SASL response could not be sent" });
            if (saslContext) runtime.clearSaslContext(saslContext);
          }
          return;
        }
        if (mech === "SCRAM-SHA-256" || mech === "SCRAM-SHA-512") {
          var done = function (out) {
            if (!saslContext || !runtime || typeof runtime.isSaslContextCurrent !== "function"
              || !runtime.isSaslContextCurrent(saslContext)) return;
            if (out.kind === "send") {
              var admission = sendPrivateSasl(out.payload);
              out.payload = "";
              if (admission && admission.kind !== "transport-admitted" && runtime.isSaslContextCurrent(saslContext)) app.ports.saslFailed.send({ reason: "SASL response could not be sent" });
              runtime.clearSaslContext(saslContext);
            }
            else if (out.kind === "fail") {
              sasl.clearCredentials();
              app.ports.saslFailed.send({ reason: "SASL authentication failed" });
              runtime.clearSaslContext(saslContext);
            } else if (out.kind === "verified") {
              sasl.clearCredentials();
              if (app.ports.saslScramVerified && typeof app.ports.saslScramVerified.send === "function") {
                app.ports.saslScramVerified.send({ mech: mech });
              }
              runtime.clearSaslContext(saslContext);
            }
          };
          if (param === "+") {
            try {
              var first = sasl.scramFirst(nick, undefined, mech);
              if (!first || !first.payload) {
                done({ kind: "fail", reason: "SASL authentication failed: no password held" });
              } else {
                done({ kind: "send", payload: first.payload });
              }
            } catch (_err) {
              done({ kind: "fail", reason: "SASL authentication failed" });
            }
          } else if (sasl.hasPendingVerify()) {
            done(sasl.scramVerify(param));
          } else {
            sasl.scramNext(param).then(done, function (_err) {
              if (saslContext && runtime && runtime.isSaslContextCurrent(saslContext)) app.ports.saslFailed.send({ reason: "SASL authentication failed" });
            });
          }
          return;
        }
        app.ports.saslFailed.send({ reason: "SASL authentication failed: unsupported mechanism" });
      });
    }
    var saslGuard = createSaslGuard(app);
    if (app.ports.saslTimerStart) {
      app.ports.saslTimerStart.subscribe(function () {
        saslGuard.start();
      });
    }
    if (app.ports.saslTimerClear) {
      app.ports.saslTimerClear.subscribe(function () {
        saslGuard.clear();
        sasl.clearCredentials();
      });
    }

    /* Saved searches: Elm owns validation-at-entry and the visible list;
       this side owns the sibling IndexedDB, the import merge, and the
       metadata-only cross-tab invalidation. Every answer is fail-closed
       (null / [] / false / zero). */
    savedSearches.onchange = function (change) {
      try {
        if (app.ports.savedSearchesChanged) {
          app.ports.savedSearchesChanged.send(change);
        }
      } catch (err) { /* port gone */ }
    };
    if (app.ports.savedSearchesChanged) {
      ensureSearchSync(function (change) {
        try { app.ports.savedSearchesChanged.send(change); } catch (err) { /* port gone */ }
      });
    }
    if (app.ports.savedSearchesList) {
      app.ports.savedSearchesList.subscribe(function () {
        savedSearches.list().then(function (rows) {
          try { app.ports.savedSearchesRows.send({ rows: rows, status: "ok" }); }
          catch (err) {
            try { app.ports.savedSearchesRows.send({ rows: [], status: "unavailable" }); }
            catch (inner) { /* port gone */ }
          }
        }, function () {
          try { app.ports.savedSearchesRows.send({ rows: [], status: "unavailable" }); }
          catch (err) { /* port gone */ }
        });
      });
    }
    if (app.ports.savedSearchesSave) {
      app.ports.savedSearchesSave.subscribe(function (req) {
        savedSearches.save(req || {}).then(function (search) {
          try { app.ports.savedSearchesSaved.send({ search: search }); }
          catch (err) { /* port gone */ }
        });
      });
    }
    if (app.ports.savedSearchesDelete) {
      app.ports.savedSearchesDelete.subscribe(function (req) {
        savedSearches.remove(req && req.id).then(function (deleted) {
          try { app.ports.savedSearchesDeleted.send({ id: req && req.id, deleted: deleted }); }
          catch (err) { /* port gone */ }
        });
      });
    }
    if (app.ports.savedSearchesClear) {
      app.ports.savedSearchesClear.subscribe(function () {
        savedSearches.clear().then(function (cleared) {
          try { app.ports.savedSearchesCleared.send({ cleared: cleared }); }
          catch (err) { /* port gone */ }
        });
      });
    }
    if (app.ports.savedSearchesExport) {
      app.ports.savedSearchesExport.subscribe(function () {
        savedSearches.exportAll().then(function (snapshot) {
          var json;
          try { json = JSON.stringify(snapshot); } catch (err) { json = ""; }
          try { app.ports.savedSearchesExported.send({ json: json }); }
          catch (err) { /* port gone */ }
        });
      });
    }
    if (app.ports.savedSearchesImport) {
      app.ports.savedSearchesImport.subscribe(function (req) {
        var raw;
        try { raw = JSON.parse(req && req.json); } catch (err) { raw = null; }
        savedSearches.importRows(raw).then(function (result) {
          try { app.ports.savedSearchesImported.send({ imported: result.imported }); }
          catch (err) { /* port gone */ }
        });
      });
    }
    if (app.ports.savedSearchesPick) {
      app.ports.savedSearchesPick.subscribe(function () {
        try {
          var picker = document.createElement("input");
          picker.type = "file";
          picker.accept = "application/json,.json";
          picker.onchange = function () {
            var file = picker.files && picker.files[0];
            if (!file) return;
            var reader = new FileReader();
            reader.onload = function () {
              try {
                app.ports.savedSearchesImportFile.send({ json: String(reader.result || "") });
              } catch (err) { /* port gone */ }
            };
            reader.onerror = function () { /* unreadable file imports nothing */ };
            reader.readAsText(file);
          };
          picker.click();
        } catch (err) { /* no DOM file picker here */ }
      });
    }
    if (app.ports.savedSearchesDownload) {
      app.ports.savedSearchesDownload.subscribe(function (req) {
        try {
          var blob = new Blob([String(req && req.json ? req.json : "")], { type: "application/json" });
          var anchor = document.createElement("a");
          anchor.href = URL.createObjectURL(blob);
          anchor.download = String(req && req.filename ? req.filename : "onyx-saved-searches.json");
          document.body.appendChild(anchor);
          anchor.click();
          setTimeout(function () {
            try {
              URL.revokeObjectURL(anchor.href);
              anchor.remove();
            } catch (err) { /* best effort cleanup */ }
          }, 1000);
        } catch (err) { /* no DOM download here */ }
      });
    }

    /* Account record / device history download — same blob-anchor
       shape as the saved-searches download, driven by Elm-built JSON
       (`encodeAccountStoreRecord` / `encodeDeviceHistoryCopy`). */
    /* Per-view transcript download — same blob-anchor shape, with the
       caller-chosen MIME allowlisted (mirroring
       `downloadConversationExport`: `text/plain` or `application/json`
       only — anything else falls back to plain text, never executes). */
    if (app.ports.transcriptDownload) {
      app.ports.transcriptDownload.subscribe(function (req) {
        try {
          var mime = req && req.mime === "application/json" ? "application/json" : "text/plain";
          var blob = new Blob([String(req && req.body ? req.body : "")], { type: mime });
          var anchor = document.createElement("a");
          anchor.href = URL.createObjectURL(blob);
          anchor.download = String(req && req.filename ? req.filename : "onyx-conversation.txt");
          anchor.rel = "noopener";
          document.body.appendChild(anchor);
          anchor.click();
          setTimeout(function () {
            try {
              URL.revokeObjectURL(anchor.href);
              anchor.remove();
            } catch (err) { /* best effort cleanup */ }
          }, 1000);
        } catch (err) { /* no DOM download here */ }
      });
    }
    if (app.ports.accountDownload) {
      app.ports.accountDownload.subscribe(function (req) {
        try {
          var blob = new Blob([String(req && req.json ? req.json : "")], { type: "application/json" });
          var anchor = document.createElement("a");
          anchor.href = URL.createObjectURL(blob);
          anchor.download = String(req && req.filename ? req.filename : "onyx-account-record.json");
          document.body.appendChild(anchor);
          anchor.click();
          setTimeout(function () {
            try {
              URL.revokeObjectURL(anchor.href);
              anchor.remove();
            } catch (err) { /* best effort cleanup */ }
          }, 1000);
        } catch (err) { /* no DOM download here */ }
      });
    }

    /* Explicit Save for chat media — mirrors `saveMediaFromUserGesture`:
       a transient <a download> click, never a gallery/background write.
       The filename is Elm-built (`mediaSaveName`); empty still defaults. */
    if (app.ports.mediaSave) {
      app.ports.mediaSave.subscribe(function (req) {
        try {
          var href = req && req.href ? String(req.href) : "";
          if (!href) return;
          /* Setting href on a live anchor bypasses Elm's virtual-dom URL
             filter, so this port enforces its own scheme allowlist: a
             `javascript:` or `data:` href must never be clicked here. */
          var parsed;
          try {
            parsed = new URL(href, (typeof location !== "undefined" && location.href) ? location.href : undefined);
          } catch (err) { return; }
          if (parsed.protocol !== "https:" && parsed.protocol !== "blob:") return;
          var anchor = document.createElement("a");
          anchor.href = parsed.href;
          anchor.download = req && req.name ? String(req.name) : "image";
          anchor.rel = "noopener noreferrer";
          anchor.target = "_blank";
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        } catch (err) { /* no DOM download here */ }
      });
    }
    app.ports.wsSend.subscribe(function (line) {
      if (privateRuntimeRequired && (!runtime || !runtime.isPrivateRuntimeActive())) return;
      socket.send(line);
    });

    app.ports.wsClose.subscribe(function () {
      socket.close();
    });

    app.ports.vaultPut.subscribe(function (req) {
      if (!runtime) {
        app.ports.vaultStored.send({ target: req && req.target || "", stored: 0 });
        return;
      }
      var owner;
      try { owner = runtime.ownerSnapshot(); } catch (_error) { owner = null; }
      if (!owner || typeof req.ownerRef !== "string" || req.ownerRef !== owner.ownerRef
        || req.accountGeneration !== owner.accountGeneration || req.connectionGeneration !== owner.connectionGeneration) {
        app.ports.vaultStored.send({ target: req && req.target || "", stored: 0 });
        return;
      }
      /* The runtime re-derives the current target policy and projects each
         row into the owner-scoped v5 store. Elm's privacy label is ignored. */
      Promise.resolve(runtime.vaultPut(req && Array.isArray(req.rows) ? req.rows : [])).then(function (result) {
        app.ports.vaultStored.send({ target: req && req.target || "", stored: result && result.status === "ready" ? result.affected : 0 });
      }, function () { app.ports.vaultStored.send({ target: req && req.target || "", stored: 0 }); });
    });

    app.ports.vaultGet.subscribe(function (req) {
      if (!runtime) {
        app.ports.vaultRows.send(Object.assign({ target: req && req.target || "", rows: [], status: "unavailable", retentionScope: safeRetentionScope(null) }, historyRequestStamp(req)));
        return;
      }
      if (runtime) {
        var target = req && typeof req.target === "string" ? req.target : "";
        var readOwner;
        try { readOwner = runtime.ownerSnapshot(); } catch (_error) { readOwner = null; }
        if (!readOwner || req.ownerRef !== readOwner.ownerRef || req.accountGeneration !== readOwner.accountGeneration || req.connectionGeneration !== readOwner.connectionGeneration) {
          app.ports.vaultRows.send(Object.assign({ target: target, rows: [], status: "unavailable", retentionScope: safeRetentionScope(null) }, historyRequestStamp(req)));
          return;
        }
        Promise.resolve(runtime.vaultGet(target, req && req.limit)).then(function (rows) {
          var current;
          try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
          if (!current || current.ownerRef !== req.ownerRef || current.accountGeneration !== req.accountGeneration || current.connectionGeneration !== req.connectionGeneration) return;
          var scope = safeRetentionScope(rows && rows.retentionScope);
          var ready = !!rows && rows.status === "ready" && scope.kind !== "unknown";
          app.ports.vaultRows.send(Object.assign({ target: target, rows: ready ? rows.rows || [] : [], status: ready ? "ok" : "unavailable", retentionScope: scope }, historyRequestStamp(req)));
        }, function () {
          app.ports.vaultRows.send(Object.assign({ target: target, rows: [], status: "unavailable", retentionScope: safeRetentionScope(null) }, historyRequestStamp(req)));
        });
      }
    });

    if (app.ports.vaultGetAround) {
      app.ports.vaultGetAround.subscribe(function (req) {
        if (!runtime) {
          app.ports.vaultRowsAround.send(Object.assign({ target: req && req.target || "", at: req && Number.isFinite(req.at) ? req.at : 0, rows: [], status: "unavailable", retentionScope: safeRetentionScope(null) }, historyRequestStamp(req)));
          return;
        }
        if (runtime) {
          var target = req && typeof req.target === "string" ? req.target : "";
          var at = req && Number.isFinite(req.at) ? req.at : 0;
          var aroundOwner;
          try { aroundOwner = runtime.ownerSnapshot(); } catch (_error) { aroundOwner = null; }
          if (!aroundOwner || req.ownerRef !== aroundOwner.ownerRef || req.accountGeneration !== aroundOwner.accountGeneration || req.connectionGeneration !== aroundOwner.connectionGeneration) {
            app.ports.vaultRowsAround.send(Object.assign({ target: target, at: at, rows: [], status: "unavailable", retentionScope: safeRetentionScope(null) }, historyRequestStamp(req)));
            return;
          }
          if (Math.abs(at) > 8640000000000000) {
            app.ports.vaultRowsAround.send(Object.assign({ target: target, at: at, rows: [], status: "unavailable", retentionScope: safeRetentionScope(null) }, historyRequestStamp(req)));
            return;
          }
          Promise.resolve(runtime.vaultGetAround(target, new Date(at).toISOString(), req && req.limit)).then(function (rows) {
            var current;
            try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
            if (!current || current.ownerRef !== req.ownerRef || current.accountGeneration !== req.accountGeneration || current.connectionGeneration !== req.connectionGeneration) return;
            var scope = safeRetentionScope(rows && rows.retentionScope);
            var ready = !!rows && rows.status === "ready" && scope.kind !== "unknown";
            app.ports.vaultRowsAround.send(Object.assign({ target: target, at: at, rows: ready ? rows.rows || [] : [], status: ready ? "ok" : "unavailable", retentionScope: scope }, historyRequestStamp(req)));
          }, function () {
            app.ports.vaultRowsAround.send(Object.assign({ target: target, at: at, rows: [], status: "unavailable", retentionScope: safeRetentionScope(null) }, historyRequestStamp(req)));
          });
        }
      });
    }

    if (app.ports.outboxQueue) {
      app.ports.outboxQueue.subscribe(function (req) {
        /* The legacy v3 outbox is retired; the runtime journal owns
           reconnect dispatch, so a queue request is always refused. */
        if (app.ports.outboxQueueFailed) app.ports.outboxQueueFailed.send({ target: req && typeof req.target === "string" ? req.target : "" });
      });
    }

    if (app.ports.outboxFlush) {
      app.ports.outboxFlush.subscribe(function () {
        if (!runtime) {
          if (app.ports.outboxFlushed) app.ports.outboxFlushed.send({ sent: [], uncertain: [], dropped: [], rows: [], sentLabels: [], waiting: 0, pruneFailed: 0, expiredPruneFailed: 0, admittedPruneFailed: 0, walkOk: false });
        }
        /* With the runtime present the legacy v3 queue is quarantined: the
           runtime journal owns reconnect dispatch; never report an empty
           legacy walk as a flush acknowledgement. */
      });
    }

    /* Outbox auto-retry: the pure terminal fold schedules one retry per
       flush while the budget lasts (`OUTBOX_AUTO_RETRY_DELAY_MS`). The
       timer fires unconditionally — an offline flush reports back waiting
       and the fold defers without burning budget, mirroring the oracle's
       `setTimeout(() => get().flushOutbox(), delayMs)`. */
    /* Timed-ban unban: Elm owns validation, the entry map, and the
       fire retry budget; the host only wakes it per key (mirroring the
       oracle's `setTimeout(fire, …)` with keyed re-entry). */
    if (app.ports.tempBanTimerStart) {
      app.ports.tempBanTimerStart.subscribe(function (req) {
        var key = req && typeof req.key === "string" ? req.key : "";
        var wait = req ? Math.max(0, Math.floor(req.delayMs)) : 0;
        if (!key) return;
        setTimeout(function () {
          try { app.ports.tempBanTimerFired.send({ key: key }); } catch (err) { /* port gone */ }
        }, wait);
      });
    }
    /* WHOIS request timeout: Elm owns the generation guard and the
       sheet update; the host only wakes the current request
       (mirroring the oracle's single re-armed `setTimeout`, so a new
       request supersedes the pending fire). */
    var whoisTimeoutHandle = null;
    if (app.ports.whoisTimeoutStart) {
      app.ports.whoisTimeoutStart.subscribe(function (req) {
        var nick = req && typeof req.nick === "string" ? req.nick : "";
        var gen = req && Number.isFinite(req.gen) ? Math.floor(req.gen) : -1;
        var wait = req ? Math.max(0, Math.floor(req.delayMs)) : 0;
        if (!nick || gen < 0 || !app.ports.whoisTimeoutFired) return;
        if (whoisTimeoutHandle !== null) {
          try { clearTimeout(whoisTimeoutHandle); } catch (err) { /* already fired */ }
          whoisTimeoutHandle = null;
        }
        whoisTimeoutHandle = setTimeout(function () {
          whoisTimeoutHandle = null;
          try { app.ports.whoisTimeoutFired.send({ nick: nick, gen: gen }); } catch (err) { /* port gone */ }
        }, wait);
      });
    }
    if (app.ports.outboxRetryStart) {
      app.ports.outboxRetryStart.subscribe(function (delayMs) {
        var wait = Math.max(0, Math.floor(delayMs));
        setTimeout(function () {
          try { app.ports.outboxRetryFired.send(null); } catch (err) { /* port gone */ }
        }, wait);
      });
    }

    if (app.ports.vaultSearch) {
      app.ports.vaultSearch.subscribe(function (req) {
        if (!runtime) {
          var unavailableSeq = req && Number.isSafeInteger(req.seq) ? req.seq : 0;
          try { app.ports.vaultSearched.send(Object.assign({ rows: [], status: "unavailable", seq: unavailableSeq, mode: req && req.mode || "exact", retentionScopes: [] }, historyRequestStamp(req))); } catch (_error) { /* port gone */ }
          return;
        }
        if (runtime) {
          var searchSeq = req && Number.isSafeInteger(req.seq) ? req.seq : 0;
          var searchMode = req && req.mode || "exact";
          var searchOwner;
          try { searchOwner = runtime.ownerSnapshot(); } catch (_error) { searchOwner = null; }
          if (!searchOwner || req.ownerRef !== searchOwner.ownerRef || req.accountGeneration !== searchOwner.accountGeneration || req.connectionGeneration !== searchOwner.connectionGeneration) {
            try { app.ports.vaultSearched.send(Object.assign({ rows: [], status: "unavailable", seq: searchSeq, mode: searchMode, retentionScopes: [] }, historyRequestStamp(req))); } catch (_error) { /* port gone */ }
            return;
          }
          Promise.resolve(runtime.vaultSearch(req && typeof req.query === "string" ? req.query : "", req && req.limit)).then(function (rows) {
            var current;
            try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
            if (!current || current.ownerRef !== req.ownerRef || current.accountGeneration !== req.accountGeneration || current.connectionGeneration !== req.connectionGeneration) return;
            var scopes = safeRetentionScopes(rows && rows.retentionScopes);
            var hasCoverage = scopes.length > 0 || !!rows && Array.isArray(rows.rows) && rows.rows.length === 0;
            var complete = !!rows && rows.status === "ready" && rows.complete === true && hasCoverage && scopes.every(function (entry) { return entry.scope.kind !== "unknown"; });
            try { app.ports.vaultSearched.send(Object.assign({ rows: complete ? rows.rows || [] : [], status: complete ? "ok" : (rows && rows.status === "ready" ? "incomplete" : "unavailable"), seq: searchSeq, mode: searchMode, retentionScopes: scopes }, historyRequestStamp(req))); } catch (_error) { /* port gone */ }
          }, function () {
            try { app.ports.vaultSearched.send(Object.assign({ rows: [], status: "unavailable", seq: searchSeq, mode: searchMode, retentionScopes: [] }, historyRequestStamp(req))); } catch (_error) { /* port gone */ }
          });
        }
      });
    }

    if (app.ports.vaultExportRequest) {
      app.ports.vaultExportRequest.subscribe(function () {
        /* The owner-scoped runtime vault has no plaintext export here. */
        try { app.ports.vaultExported.send({ targets: 0, messages: 0 }); } catch (_error) { /* port gone */ }
      });
    }

    /* Device history copy rows: the owner-scoped runtime vault exposes no
       plaintext dump, so the copy is always empty. */
    if (app.ports.deviceHistoryCopyRequest) {
      app.ports.deviceHistoryCopyRequest.subscribe(function (req) {
        var seq = (req && typeof req.seq === "number") ? req.seq : 0;
        try { app.ports.deviceHistoryCopyRows.send({ seq: seq, exportedAt: "", json: "[]" }); } catch (_error) { /* port gone */ }
      });
    }

    /* Vault import (`vaultImportPick`) is not wired: imported rows could
       only land in the retired v3 store. */

    /* Upload picker + send wiring (bridge functions live at top
       level beside the node probe so smokes can drive them). */
    var pendingUploadFiles = {};
    var activeUploadPicker = null;

    function closeUploadPicker(picker) {
      if (picker !== activeUploadPicker) return;
      activeUploadPicker = null;
      picker.remove();
    }

    if (app.ports.uploadPick) {
      app.ports.uploadPick.subscribe(function (req) {
        var picker;
        try {
          if (activeUploadPicker) closeUploadPicker(activeUploadPicker);
          picker = document.createElement("input");
          picker.type = "file";
          picker.className = "sr-only";
          picker.tabIndex = -1;
          picker.setAttribute("aria-hidden", "true");
          if (req && typeof req.accept === "string" && req.accept) picker.accept = req.accept;
          if (req && req.multiple === true) picker.multiple = true;
          picker.oncancel = function () { closeUploadPicker(picker); };
          picker.onchange = function () {
            if (picker !== activeUploadPicker) return;
            var files = [];
            var held = [];
            var list = picker.files || [];
            for (var i = 0; i < list.length; i += 1) {
              var file = list[i];
              files.push({ name: file.name || "", size: file.size || 0, mime: file.type || "" });
              held.push(file);
            }
            closeUploadPicker(picker);
            pendingUploadFiles[req && req.key] = held;
            try {
              app.ports.uploadPicked.send({ key: (req && req.key) || "", files: files });
            } catch (err) { /* port gone */ }
          };
          activeUploadPicker = picker;
          document.body.appendChild(picker);
          picker.click();
        } catch (err) {
          if (picker) closeUploadPicker(picker);
        }
      });
    }

    var composerDropSeq = 0;
    function stageComposerFiles(fileList) {
      if (!app.ports.uploadPicked || !fileList || !fileList.length) return false;
      var files = [];
      var held = [];
      for (var i = 0; i < fileList.length; i += 1) {
        var f = fileList[i];
        if (!f) continue;
        files.push({ name: f.name || "pasted-image.png", size: f.size || 0, mime: f.type || "" });
        held.push(f);
      }
      if (!held.length) return false;
      composerDropSeq += 1;
      var dropKey = "drop-" + String(composerDropSeq) + "-" + String(Date.now());
      pendingUploadFiles[dropKey] = held;
      try {
        app.ports.uploadPicked.send({ key: dropKey, files: files });
      } catch (err) { /* port gone */ }
      return true;
    }

    function composerFormFor(target) {
      return target && typeof target.closest === "function" ? target.closest(".onyx-composer") : null;
    }

    function handleComposerDragOver(event) {
      var form = composerFormFor(event.target);
      if (!form) return;
      var dt = event.dataTransfer;
      if (!dt || !dt.types || Array.prototype.indexOf.call(dt.types, "Files") === -1) return;
      event.preventDefault();
      form.classList.add("is-drag-over");
    }

    function handleComposerDragLeave(event) {
      var form = composerFormFor(event.target);
      if (!form) return;
      if (event.relatedTarget && form.contains(event.relatedTarget)) return;
      form.classList.remove("is-drag-over");
    }

    function handleComposerDrop(event) {
      var form = composerFormFor(event.target);
      if (!form) return;
      form.classList.remove("is-drag-over");
      var dt = event.dataTransfer;
      if (!dt || !dt.files || !dt.files.length) return;
      event.preventDefault();
      stageComposerFiles(dt.files);
    }

    function handleComposerPaste(event) {
      var target = event.target;
      if (!target || target.id !== "onyx-composer-input") return;
      var cd = event.clipboardData;
      if (!cd) return;
      var images = [];
      if (cd.items && cd.items.length) {
        for (var i = 0; i < cd.items.length; i += 1) {
          var item = cd.items[i];
          if (item && item.kind === "file" && typeof item.type === "string" && item.type.indexOf("image/") === 0) {
            var file = typeof item.getAsFile === "function" ? item.getAsFile() : null;
            if (file) images.push(file);
          }
        }
      } else if (cd.files && cd.files.length) {
        for (var j = 0; j < cd.files.length; j += 1) {
          var cf = cd.files[j];
          if (cf && typeof cf.type === "string" && cf.type.indexOf("image/") === 0) images.push(cf);
        }
      }
      if (!images.length) return;
      event.preventDefault();
      stageComposerFiles(images);
    }

    var hasDomListeners = typeof document !== "undefined" && typeof document.addEventListener === "function";
    if (hasDomListeners) {
      document.addEventListener("dragover", handleComposerDragOver);
      document.addEventListener("dragleave", handleComposerDragLeave);
      document.addEventListener("drop", handleComposerDrop);
      document.addEventListener("paste", handleComposerPaste);
    }
    function handleNetworkOnline() {
      if (typeof document === "undefined") return;
      var el = document.getElementById("onyx-platform-status");
      if (el && el.dataset && el.dataset.offline === "true") { el.textContent = ""; delete el.dataset.offline; }
    }
    function handleNetworkOffline() {
      if (typeof document === "undefined") return;
      var el = document.getElementById("onyx-platform-status");
      if (el && typeof location !== "undefined" && location.protocol !== "zero:") {
        el.textContent = "You are offline. Drafts and local history stay on this device.";
        if (el.dataset) el.dataset.offline = "true";
      }
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", handleNetworkOnline);
      window.addEventListener("offline", handleNetworkOffline);
    }
    if (runtime && typeof runtime.onDispose === "function") {
      runtime.onDispose(function () {
        if (hasDomListeners) {
          document.removeEventListener("dragover", handleComposerDragOver);
          document.removeEventListener("dragleave", handleComposerDragLeave);
          document.removeEventListener("drop", handleComposerDrop);
          document.removeEventListener("paste", handleComposerPaste);
        }
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("online", handleNetworkOnline);
          window.removeEventListener("offline", handleNetworkOffline);
        }
        for (var key in pendingUploadFiles) {
          if (Object.prototype.hasOwnProperty.call(pendingUploadFiles, key)) delete pendingUploadFiles[key];
        }
      });
    }

    if (app.ports.uploadSend) {
      app.ports.uploadSend.subscribe(function (req) {
        var held = (req && pendingUploadFiles[req.key]) || [];
        var file = held[req ? req.index : 0];
        var key = (req && req.key) || "";
        var index = (req && typeof req.index === "number") ? req.index : 0;
        var sender;
        if (typeof XMLHttpRequest !== "undefined") {
          sender = uploadSendXhr(file, req ? req.endpoint : "", req ? req.fieldName : "file", function (progress) {
            try {
              if (app.ports.uploadProgress) {
                app.ports.uploadProgress.send({ key: key, index: index, loaded: progress.loaded, total: progress.total });
              }
            } catch (err) { /* port gone */ }
          });
        } else {
          sender = uploadSendFile(file, req ? req.endpoint : "", req ? req.fieldName : "file");
        }
        sender.then(function (outcome) {
          /* Release the File on every settle. Elm has no resend from a
             failed attachment (StagedFailed never returns to ready), so
             holding a failed index would only pin its bytes until the
             page closes. Drop the key when every file is released. */
          if (pendingUploadFiles[key] === held && index >= 0 && index < held.length) {
            held[index] = null;
            if (held.every(function (entry) { return entry === null; })) delete pendingUploadFiles[key];
          }
          try {
            app.ports.uploadDone.send({
              key: (req && req.key) || "",
              index: (req && typeof req.index === "number") ? req.index : 0,
              ok: outcome.ok,
              status: outcome.status,
              body: outcome.body,
              contentType: outcome.contentType
            });
          } catch (err) { /* port gone */ }
        });
      });
    }

    if (app.ports.previewFetch) {
      app.ports.previewFetch.subscribe(function (req) {
        previewGet(req ? req.endpoint : "", req ? req.url : "").then(function (outcome) {
          try {
            app.ports.previewDone.send({
              key: (req && req.key) || "",
              ok: outcome.ok,
              status: outcome.status,
              body: outcome.body
            });
          } catch (err) { /* port gone */ }
        });
      });
    }

    if (app.ports.passkeySupport) {
      try { app.ports.passkeySupport.send({ supported: passkeySupported() === true }); } catch (err) { /* port gone */ }
    }

    app.ports.passkeyCreate.subscribe(function (req) {
      if (privateRuntimeRequired) {
        try { app.ports.passkeyError.send({ message: "Passkey registration is handled by the private runtime." }); } catch (_err) { /* port gone */ }
        return;
      }
      runCreate(app, req);
    });

    app.ports.passkeyGet.subscribe(function (req) {
      if (privateRuntimeRequired) {
        try { app.ports.passkeyError.send({ message: "Passkey sign-in is handled by the private runtime." }); } catch (_err) { /* port gone */ }
        return;
      }
      runGet(app, req);
    });

    app.ports.passkeySettleRequest.subscribe(function () {
      setTimeout(function () { app.ports.passkeySettle.send(null); }, 80);
    });

    if (app.ports.vhostRefreshRequest) {
      app.ports.vhostRefreshRequest.subscribe(function () {
        setTimeout(function () { app.ports.vhostRefresh.send(null); }, 300);
      });
    }

    /* DM, room and group crypto belong to the private runtime. These
       wirings forward DM/room opens to it and refuse everything else
       fail-closed; no key material is ever created on this side. */
    wireE2ee(app, runtime);
    wireRoom(app, runtime);
    wireGroupControl(app);
    wireGroupDirectory(app);
    wireGroupPublisher(app);

    var attribution = createAttributionIdentity({});
    wireAttribution(app, attribution);

    /* Web push and the binary media plane are not wired here: the runtime
       owns the socket they would need. */
    wireGroupWelcome(app);
    return true;
  }

  var CEREMONY_TIMEOUT_MS = 120000;

  function bytesToB64url(bytes) {
    var bin = "";
    for (var i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function passkeySupported() {
    var credentials = typeof navigator !== "undefined" ? navigator.credentials : undefined;
    return (
      typeof window !== "undefined" &&
      window.isSecureContext === true &&
      typeof window.PublicKeyCredential === "function" &&
      credentials &&
      typeof credentials.create === "function" &&
      typeof credentials.get === "function"
    );
  }

  function runCreate(app, req) {
    if (!passkeySupported()) {
      app.ports.passkeyError.send({ message: "Passkeys are not available in this browser." });
      return;
    }
    var challenge = new Uint8Array(req.challenge);
    var accountBytes = new TextEncoder().encode(req.account);
    var promise = navigator.credentials.create({
      publicKey: {
        challenge: challenge,
        rp: { id: req.rpId, name: req.rpId },
        user: { id: accountBytes, name: req.account, displayName: req.account },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -8 }
        ],
        authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
        timeout: CEREMONY_TIMEOUT_MS,
        attestation: "none"
      }
    });
    Promise.resolve(promise).then(function (cred) {
      if (!cred) {
        app.ports.passkeyError.send({ message: "Passkey creation was cancelled." });
        return;
      }
      var response = cred.response;
      app.ports.passkeyCreated.send({
        credId: bytesToB64url(new Uint8Array(cred.rawId)),
        clientDataJSON: bytesToB64url(new Uint8Array(response.clientDataJSON)),
        authData: bytesToB64url(new Uint8Array(response.getAuthenticatorData()))
      });
    }).catch(function (err) {
      app.ports.passkeyError.send({ message: String((err && err.message) || err) });
    });
  }

  function runGet(app, req) {
    if (!passkeySupported()) {
      app.ports.passkeyError.send({ message: "Passkeys are not available in this browser." });
      return;
    }
    var challenge = new Uint8Array(req.challenge);
    var allow = (req.allowCreds || []).map(function (bytes) {
      return { type: "public-key", id: new Uint8Array(bytes) };
    });
    var promise = navigator.credentials.get({
      publicKey: {
        challenge: challenge,
        rpId: req.rpId,
        allowCredentials: allow,
        userVerification: "preferred",
        timeout: CEREMONY_TIMEOUT_MS
      }
    });
    Promise.resolve(promise).then(function (cred) {
      if (!cred) {
        app.ports.passkeyError.send({ message: "Passkey sign-in was cancelled." });
        return;
      }
      var response = cred.response;
      app.ports.passkeyAssertion.send({
        credId: bytesToB64url(new Uint8Array(cred.rawId)),
        clientDataJSON: bytesToB64url(new Uint8Array(response.clientDataJSON)),
        authData: bytesToB64url(new Uint8Array(response.authenticatorData)),
        signature: bytesToB64url(new Uint8Array(response.signature))
      });
    }).catch(function (err) {
      app.ports.passkeyError.send({ message: String((err && err.message) || err) });
    });
  }

  /* ── Device key store (`onyx-keys` IndexedDB) ───────────────────────
     Holds only the per-owner account-attribution signing keys below. DM,
     room and group keys live in the private runtime, never here. */

  var E2EE_KEYS_DB = "onyx-keys";
  var E2EE_KEYS_STORE = "device";

  function e2eeOpenDb(name, store, onReady) {
    if (!("indexedDB" in global)) {
      onReady(null);
      return;
    }
    var req = global.indexedDB.open(name, 1);
    req.onupgradeneeded = function () {
      if (!req.result.objectStoreNames.contains(store)) {
        req.result.createObjectStore(store);
      }
    };
    req.onsuccess = function () { onReady(req.result); };
    req.onerror = function () { onReady(null); };
  }

  /* get resolves null when the key is absent and undefined when the
     store itself could not be read — callers MUST fail closed on
     undefined but may generate/pin-on-first-use on null. */
  function idbKV(dbName, storeName) {
    return {
      get: function (key) {
        return new Promise(function (resolve) {
          e2eeOpenDb(dbName, storeName, function (db) {
            if (!db) { resolve(undefined); return; }
            try {
              var tx = db.transaction(storeName, "readonly");
              var get = tx.objectStore(storeName).get(key);
              tx.oncomplete = function () {
                db.close();
                resolve(get.result === undefined ? null : get.result);
              };
              tx.onerror = tx.onabort = function () { db.close(); resolve(undefined); };
            } catch (err) { db.close(); resolve(undefined); }
          });
        });
      },
      set: function (key, value) {
        return new Promise(function (resolve) {
          e2eeOpenDb(dbName, storeName, function (db) {
            if (!db) { resolve(false); return; }
            try {
              var tx = db.transaction(storeName, "readwrite");
              tx.objectStore(storeName).put(value, key);
              tx.oncomplete = function () { db.close(); resolve(true); };
              tx.onerror = tx.onabort = function () { db.close(); resolve(false); };
            } catch (err) { db.close(); resolve(false); }
          });
        });
      },
      del: function (key) {
        return new Promise(function (resolve) {
          e2eeOpenDb(dbName, storeName, function (db) {
            if (!db) { resolve(false); return; }
            try {
              var tx = db.transaction(storeName, "readwrite");
              tx.objectStore(storeName).delete(key);
              tx.oncomplete = function () { db.close(); resolve(true); };
              tx.onerror = tx.onabort = function () { db.close(); resolve(false); };
            } catch (err) { db.close(); resolve(false); }
          });
        });
      }
    };
  }

  function memKV() {
    var map = {};
    return {
      get: function (key) { return Promise.resolve(Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null); },
      set: function (key, value) { map[key] = value; return Promise.resolve(true); },
      del: function (key) { delete map[key]; return Promise.resolve(true); }
    };
  }

  /* ── Account-attribution identity (IDENTITY ADD / RESIDENCE) ─────────
     Ports-side half of the attribution slice: one non-extractable
     Ed25519 pair per (server, account) owner, stored under
     `sign-v1:<sha256(ownerKey)>` so identities on different accounts or
     servers cannot be linked (the legacy device-wide `sign-v1` row is
     left in place and never read), the two daemon transcripts byte-matched
     to `src/lib/e2ee/deviceSign.ts`, and the owner-scoped
     `onyx:attribution-enrolled` localStorage marker mirroring
     `src/lib/irc/attribution.ts` (legacy ownerless
     `onyx:attribution-enrolled:<account>` rows quarantined, never
     claimed). Elm (`Attribution`) owns validation, generation guards,
     and the state machine; this side only answers `RequestEnroll` /
     `RequestResidenceSign` and records `ConfirmEnrolled`. Any failure —
     unreadable store, corrupt row, unparsable request, sign error —
     resolves null / false and Elm stays on the daemon's conservative
     UID path, never a weaker proof. Takes injectable stores so node can
     smoke-test transcripts + key lifecycle deterministically. */

  var ATTRIBUTION_SIGN_KEY_ID = "sign-v1";
  var ATTRIBUTION_IDENTITY_DOMAIN = "ONYX-ACCOUNT-IDENTITY-v1";
  var ATTRIBUTION_RESIDENCE_DOMAIN = "ONYX-ACCOUNT-RESIDENCE-v1";
  var ATTRIBUTION_RESIDENCE_MAGIC = 0x41525031; // "ARP1"
  var ATTRIBUTION_ENROLLED_BASE_KEY = "onyx:attribution-enrolled";
  var ATTRIBUTION_MAX_ACCOUNT_LEN = 64;
  var ATTRIBUTION_LABEL_RE = /^[A-Za-z0-9._-]{1,32}$/;
  var ATTRIBUTION_NODE_HEX_RE = /^[0-9a-f]{16}$/;
  var ATTRIBUTION_PUB_BYTES = 32;
  var ATTRIBUTION_SIG_BYTES = 64;

  function attributionToHex(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++) {
      var h = bytes[i].toString(16);
      out += h.length === 1 ? "0" + h : h;
    }
    return out;
  }

  function attributionAccountBytes(account, TextEnc) {
    if (typeof account !== "string") return null;
    var bytes = new TextEnc().encode(account);
    if (bytes.length === 0 || bytes.length > ATTRIBUTION_MAX_ACCOUNT_LEN) return null;
    return bytes;
  }

  function attributionOwnerKey(serverUrl, identity) {
    if (typeof serverUrl !== "string" || !serverUrl || serverUrl.length > 2048 || serverUrl !== serverUrl.trim()) return null;
    if (typeof identity !== "string" || !identity || identity.length > 256 || identity !== identity.trim()) return null;
    return JSON.stringify([serverUrl, identity.toLowerCase()]);
  }

  function createAttributionIdentity(deps) {
    deps = deps || {};
    // An explicitly injected null disables the capability (fail-closed);
    // only an absent dep falls back to the ambient global.
    var subtle = deps.subtle !== undefined ? deps.subtle : ((global.crypto && global.crypto.subtle) || null);
    var keyStore = deps.keyStore || idbKV(E2EE_KEYS_DB, E2EE_KEYS_STORE);
    var TextEnc = deps.TextEncoder !== undefined ? deps.TextEncoder : global.TextEncoder;
    var rand = deps.random || function (n) {
      var bytes = new Uint8Array(n);
      global.crypto.getRandomValues(bytes);
      return bytes;
    };
    // Injectable synchronous string store for the enrolled marker
    // (localStorage in production, a plain object in smokes).
    var markerStore = deps.markerStore || null;

    function usable() {
      return !!subtle && !!TextEnc && typeof CryptoKey !== "undefined";
    }

    function markerGet(key) {
      if (markerStore) return markerStore.get(key);
      try {
        if (typeof localStorage === "undefined") return null;
        return localStorage.getItem(key);
      } catch (err) { return null; }
    }

    function markerSet(key, value) {
      if (markerStore) { markerStore.set(key, value); return true; }
      try {
        if (typeof localStorage === "undefined") return false;
        localStorage.setItem(key, value);
        return true;
      } catch (err) { return false; }
    }

    function markerRemove(key) {
      if (markerStore) { markerStore.remove(key); return; }
      try {
        if (typeof localStorage !== "undefined") localStorage.removeItem(key);
      } catch (err) { /* private mode — the marker is ignored anyway */ }
    }

    function enrolledKey(serverUrl, account) {
      var ownerKey = attributionOwnerKey(serverUrl, account);
      return ownerKey ? ATTRIBUTION_ENROLLED_BASE_KEY + ":owner:" + encodeURIComponent(ownerKey) : null;
    }

    function validSigningPair(value) {
      if (!value || typeof value !== "object") return Promise.resolve(null);
      var priv = value.privateKey;
      var pub = value.publicKey;
      if (!(priv instanceof CryptoKey) || !(pub instanceof CryptoKey)) return Promise.resolve(null);
      if (priv.type !== "private" || pub.type !== "public" || priv.extractable) return Promise.resolve(null);
      if (priv.algorithm.name !== "Ed25519" || pub.algorithm.name !== "Ed25519") return Promise.resolve(null);
      if (priv.usages.indexOf("sign") === -1 || pub.usages.indexOf("verify") === -1) return Promise.resolve(null);
      return subtle.exportKey("raw", pub).then(function (raw) {
        var bytes = new Uint8Array(raw);
        if (bytes.length !== ATTRIBUTION_PUB_BYTES) return null;
        var nonzero = 0;
        for (var i = 0; i < bytes.length; i++) nonzero |= bytes[i];
        if (nonzero === 0) return null;
        var challenge = rand(32);
        return subtle.sign("Ed25519", priv, challenge).then(function (sig) {
          return subtle.verify("Ed25519", pub, sig, challenge).then(function (ok) {
            return ok ? { privateKey: priv, publicKey: pub, publicRaw: bytes } : null;
          });
        });
      }).catch(function () { return null; });
    }

    /* One signing key per (server, account) owner, so a server that
       advertises ACCOUNTRESIDENCE cannot link two accounts (or the same
       device on two servers) by a shared public key or label. The row id
       hashes the owner so the store never holds the account in clear. */
    function signKeyId(serverUrl, account) {
      var ownerKey = attributionOwnerKey(serverUrl, account);
      if (!ownerKey || !subtle || !TextEnc) return Promise.resolve(null);
      return subtle.digest("SHA-256", new TextEnc().encode(ownerKey)).then(function (digest) {
        return ATTRIBUTION_SIGN_KEY_ID + ":" + attributionToHex(new Uint8Array(digest));
      }).catch(function () { return null; });
    }

    function signingKeys(serverUrl, account) {
      return signKeyId(serverUrl, account).then(function (keyId) {
        if (!keyId) return null;
        return signingKeysAt(keyId);
      }).catch(function () { return null; });
    }

    function signingKeysAt(keyId) {
      return keyStore.get(keyId).then(function (stored) {
        // undefined = unreadable store: fail closed, never generate.
        // null = absent: generate once, persist, re-read. A corrupt row
        // is never treated as absence — it fails closed instead of
        // silently rotating the device identity.
        if (stored === undefined) return null;
        if (stored === null) {
          return subtle.generateKey("Ed25519", false, ["sign", "verify"]).then(function (kp) {
            return keyStore.set(keyId, kp).then(function (ok) {
              if (!ok) return null;
              return keyStore.get(keyId).then(function (durable) {
                if (durable === undefined || durable === null) return null;
                return validSigningPair(durable).then(function (valid) {
                  if (!valid) return null;
                  return subtle.exportKey("raw", valid.publicKey).then(function (raw) {
                    return { privateKey: valid.privateKey, publicKey: valid.publicKey, publicRaw: new Uint8Array(raw) };
                  });
                });
              });
            });
          });
        }
        return validSigningPair(stored);
      }).catch(function () { return null; });
    }

    // "ONYX-ACCOUNT-IDENTITY-v1" ‖ 0x00 ‖ account ‖ 0x00 ‖ label ‖ 0x00 ‖ pub(32).
    function buildIdentityTranscript(account, label, publicRaw) {
      var acct = attributionAccountBytes(account, TextEnc);
      if (!acct || !ATTRIBUTION_LABEL_RE.test(label) || publicRaw.length !== ATTRIBUTION_PUB_BYTES) return null;
      var domain = new TextEnc().encode(ATTRIBUTION_IDENTITY_DOMAIN);
      var labelBytes = new TextEnc().encode(label);
      var out = new Uint8Array(domain.length + 1 + acct.length + 1 + labelBytes.length + 1 + publicRaw.length);
      var off = 0;
      out.set(domain, off); off += domain.length;
      out[off++] = 0;
      out.set(acct, off); off += acct.length;
      out[off++] = 0;
      out.set(labelBytes, off); off += labelBytes.length;
      out[off++] = 0;
      out.set(publicRaw, off);
      return out;
    }

    // "ARP1"(u32 BE) ‖ len8(account) ‖ account ‖ node:u64 BE ‖
    // epoch:u64 BE ‖ expiry_ms:u64 BE, framed as
    // "ONYX-ACCOUNT-RESIDENCE-v1" ‖ 0x00 ‖ unsigned-wire.
    function buildResidenceMessage(account, nodeHex, epoch, expiryMs) {
      var acct = attributionAccountBytes(account, TextEnc);
      if (!acct || !ATTRIBUTION_NODE_HEX_RE.test(nodeHex)) return null;
      if (!Number.isSafeInteger(epoch) || epoch < 0) return null;
      if (!Number.isSafeInteger(expiryMs) || expiryMs < 0) return null;
      var node = new Uint8Array(8);
      var nodeView = new DataView(node.buffer);
      // 16 hex chars = 8 bytes, big-endian; parse in two u32 halves so
      // values above 2^53 still encode exactly.
      nodeView.setUint32(0, parseInt(nodeHex.slice(0, 8), 16), false);
      nodeView.setUint32(4, parseInt(nodeHex.slice(8, 16), 16), false);
      var unsigned = new Uint8Array(4 + 1 + acct.length + 8 + 8 + 8);
      var view = new DataView(unsigned.buffer);
      view.setUint32(0, ATTRIBUTION_RESIDENCE_MAGIC, false);
      unsigned[4] = acct.length;
      unsigned.set(acct, 5);
      var off = 5 + acct.length;
      unsigned.set(node, off); off += 8;
      view.setBigUint64(off, BigInt(epoch), false); off += 8;
      view.setBigUint64(off, BigInt(expiryMs), false);
      var domain = new TextEnc().encode(ATTRIBUTION_RESIDENCE_DOMAIN);
      var out = new Uint8Array(domain.length + 1 + unsigned.length);
      out.set(domain, 0);
      out[domain.length] = 0;
      out.set(unsigned, domain.length + 1);
      return out;
    }

    function signMessage(keys, message) {
      return subtle.sign("Ed25519", keys.privateKey, message).then(function (sig) {
        var bytes = new Uint8Array(sig);
        if (bytes.length !== ATTRIBUTION_SIG_BYTES) return null;
        return attributionToHex(bytes);
      }).catch(function () { return null; });
    }

    function validGen(gen) {
      return typeof gen === "number" && Number.isInteger(gen) && gen >= 0;
    }

    function enroll(req) {
      if (!usable()) return Promise.resolve(null);
      req = req || {};
      if (typeof req.serverUrl !== "string" || !req.serverUrl) return Promise.resolve(null);
      if (!attributionAccountBytes(req.account, TextEnc)) return Promise.resolve(null);
      if (!ATTRIBUTION_NODE_HEX_RE.test(req.nodeHex || "")) return Promise.resolve(null);
      if (!validGen(req.gen)) return Promise.resolve(null);
      var serverUrl = req.serverUrl;
      var account = req.account;
      var nodeHex = req.nodeHex;
      var gen = req.gen;
      return signingKeys(serverUrl, account).then(function (keys) {
        if (!keys) return null;
        var publicHex = attributionToHex(keys.publicRaw);
        var label = "onyx-" + publicHex.slice(0, 16);
        // The pre-owner key cannot prove which server confirmed it:
        // quarantine it instead of attributing it to this endpoint.
        markerRemove(ATTRIBUTION_ENROLLED_BASE_KEY + ":" + account);
        var key = enrolledKey(serverUrl, account);
        var alreadyEnrolled = !!key && markerGet(key) === publicHex;
        if (alreadyEnrolled) {
          return { account: account, nodeHex: nodeHex, gen: gen, label: label, publicHex: publicHex, sig: "", alreadyEnrolled: true };
        }
        var transcript = buildIdentityTranscript(account, label, keys.publicRaw);
        if (!transcript) return null;
        return signMessage(keys, transcript).then(function (sig) {
          if (!sig) return null;
          return { account: account, nodeHex: nodeHex, gen: gen, label: label, publicHex: publicHex, sig: sig, alreadyEnrolled: false };
        });
      }).catch(function () { return null; });
    }

    function residence(req) {
      if (!usable()) return Promise.resolve(null);
      req = req || {};
      if (typeof req.serverUrl !== "string" || !req.serverUrl) return Promise.resolve(null);
      if (!attributionAccountBytes(req.account, TextEnc)) return Promise.resolve(null);
      if (!ATTRIBUTION_NODE_HEX_RE.test(req.nodeHex || "")) return Promise.resolve(null);
      if (!validGen(req.gen)) return Promise.resolve(null);
      var account = req.account;
      var nodeHex = req.nodeHex;
      var epoch = req.epoch;
      var expiryMs = req.expiryMs;
      var gen = req.gen;
      var message = buildResidenceMessage(account, nodeHex, epoch, expiryMs);
      if (!message) return Promise.resolve(null);
      return signingKeys(req.serverUrl, account).then(function (keys) {
        if (!keys) return null;
        return signMessage(keys, message).then(function (sig) {
          if (!sig) return null;
          return { account: account, nodeHex: nodeHex, epoch: epoch, expiryMs: expiryMs, gen: gen, sig: sig };
        });
      }).catch(function () { return null; });
    }

    function confirmEnrolled(req) {
      req = req || {};
      if (typeof req.serverUrl !== "string" || !req.serverUrl) return false;
      if (!attributionAccountBytes(req.account, TextEnc)) return false;
      if (typeof req.publicHex !== "string" || !/^[0-9a-f]{64}$/.test(req.publicHex)) return false;
      var key = enrolledKey(req.serverUrl, req.account);
      if (!key) return false;
      return markerSet(key, req.publicHex);
    }

    return {
      enroll: enroll,
      residence: residence,
      confirmEnrolled: confirmEnrolled,
      buildIdentityTranscript: buildIdentityTranscript,
      buildResidenceMessage: buildResidenceMessage,
      enrolledKey: enrolledKey,
      signKeyId: signKeyId
    };
  }

  function wireAttribution(app, attribution) {
    if (app.ports.attributionEnrollRequest) {
      app.ports.attributionEnrollRequest.subscribe(function (req) {
        attribution.enroll(req).then(function (reply) {
          app.ports.attributionEnrollReply.send(reply);
        }).catch(function () {
          app.ports.attributionEnrollReply.send(null);
        });
      });
    }
    if (app.ports.attributionResidenceRequest) {
      app.ports.attributionResidenceRequest.subscribe(function (req) {
        attribution.residence(req).then(function (reply) {
          app.ports.attributionResidenceReply.send(reply);
        }).catch(function () {
          app.ports.attributionResidenceReply.send(null);
        });
      });
    }
    if (app.ports.attributionConfirmEnrolled) {
      app.ports.attributionConfirmEnrolled.subscribe(function (req) {
        attribution.confirmEnrolled(req);
      });
    }
  }

  /* Group control plane: the runtime's private ingress owns verification,
     installation, publisher identity and room keys. Every request here is
     answered with a closed verdict so Elm never waits on a dead bridge. */
  function wireGroupWelcome(app) {
    if (app.ports.groupWelcomeOpen) {
      app.ports.groupWelcomeOpen.subscribe(function (req) {
        app.ports.groupWelcomeOpened.send({ key: req && req.key || "", room: req && req.room || "", epoch: req && req.epoch || 0, ok: false, reason: "private-runtime-required" });
      });
    }
  }

  function wireGroupPublisher(app) {
    if (app.ports.groupPublisherProject) {
      app.ports.groupPublisherProject.subscribe(function () {
        app.ports.groupPublisherIdentity.send(null);
      });
    }
  }

  /* Room envelopes (`ONYXROOM1 `) seal and open only inside the runtime,
     under its owner-scoped epoch keys; this side forwards opens with the
     current owner stamp and refuses seals, so a room never downgrades to
     plaintext. */
  function wireRoom(app, runtime) {
    app.ports.roomSealRequest.subscribe(function (req) {
      app.ports.roomSealFailed.send({ room: req && req.room || "", recoveryRequired: true, notProvisioned: true });
    });

    app.ports.roomOpenRequest.subscribe(function (req) {
      var fail = function () { app.ports.roomOpenFailed.send({ room: req && req.room || "", messageId: req && req.messageId || "", envelope: req && req.envelope || "" }); };
      var owner; try { owner = runtime ? runtime.ownerSnapshot() : null; } catch (_e) { owner = null; }
      if (!owner || !req || typeof req.room !== "string" || typeof req.envelope !== "string" || typeof runtime.openRoomFromCurrentEpoch !== "function") { fail(); return; }
      var bytes = new Uint8Array(18); crypto.getRandomValues(bytes);
      var requestId = Array.from(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("").slice(0, 32);
      Promise.resolve(runtime.openRoomFromCurrentEpoch({ owner: owner, conversationId: req.room, envelope: req.envelope, requestId: requestId })).then(function (plaintext) {
        var current; try { current = runtime.ownerSnapshot(); } catch (_e) { current = null; }
        if (!current || current.ownerRef !== owner.ownerRef || current.connectionGeneration !== owner.connectionGeneration || current.accountGeneration !== owner.accountGeneration) return;
        if (typeof plaintext === "string") app.ports.roomOpened.send({ room: req.room, messageId: req.messageId, envelope: req.envelope, plaintext: plaintext });
        else fail();
      }, fail);
    });
  }

  function wireGroupDirectory(app) {
    app.ports.groupDirectoryDerive.subscribe(function (req) {
      app.ports.groupDirectoryDerived.send({ account: req && req.account || "", rows: [] });
    });
  }

  function wireGroupControl(app) {
    app.ports.groupControlInstall.subscribe(function (req) {
      /* Metadata-only verification cannot install accepted state. The
         runtime's private ingress owns original signed records and pins. */
      app.ports.groupControlVerified.send({
        channel: req && req.channel || "", epoch: req && req.epoch || 0,
        signerB64: req && req.signerB64 || "", fromAccount: req && req.fromAccount || "",
        fromDevice: req && req.fromDevice || "", toAccount: req && req.toAccount || null,
        toDevice: req && req.toDevice || null, kind: req && req.kind || "",
        payload: "", signatureValid: false, trust: "private-runtime-required"
      });
    });
  }

  /* DM envelopes (`ONYXDM1 `) seal inside the runtime's send path and open
     only through `runtime.openDmFromCurrentPeer` under the current owner
     stamp. A seal request here always fails closed (never plaintext). */
  function wireE2ee(app, runtime) {
    app.ports.dmSealRequest.subscribe(function (req) {
      app.ports.dmSealFailed.send({ target: req && req.target || "", keyChanged: false, schedId: req && req.schedId !== undefined ? req.schedId : null });
    });

    app.ports.dmOpenRequest.subscribe(function (req) {
      var owner = null;
      try { owner = runtime && typeof runtime.ownerSnapshot === "function" ? runtime.ownerSnapshot() : null; } catch (_error) { owner = null; }
      var stampMatches = !!(owner && req && req.runtimeOwnerRef === owner.ownerRef
        && req.accountGeneration === owner.accountGeneration
        && req.connectionGeneration === owner.connectionGeneration);
      if (!stampMatches || typeof runtime.openDmFromCurrentPeer !== "function") {
        app.ports.dmOpenFailed.send({ peer: req && req.peer || "", messageId: req && req.messageId || "", keyChanged: false });
        return;
      }
      var requestId;
      try {
        var requestBytes = new Uint8Array(16);
        global.crypto.getRandomValues(requestBytes);
        requestId = "dmopen-" + Array.prototype.map.call(requestBytes, function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
        requestBytes.fill(0);
      } catch (_error) { requestId = ""; }
      if (!requestId) {
        app.ports.dmOpenFailed.send({ peer: req.peer, messageId: req.messageId, keyChanged: false });
        return;
      }
      Promise.resolve(runtime.openDmFromCurrentPeer({ owner: owner, conversationId: req.peer, envelope: req.envelope, requestId: requestId }))
        .then(function (plaintext) {
          var current;
          try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
          if (!current || current.ownerRef !== owner.ownerRef || current.accountGeneration !== owner.accountGeneration
            || current.connectionGeneration !== owner.connectionGeneration) return;
          if (typeof plaintext === "string") {
            app.ports.dmOpened.send({ peer: req.peer, messageId: req.messageId, envelope: req.envelope, plaintext: plaintext });
          } else {
            app.ports.dmOpenFailed.send({ peer: req.peer, messageId: req.messageId, keyChanged: true });
          }
        }, function () {
          var current;
          try { current = runtime.ownerSnapshot(); } catch (_error) { current = null; }
          if (current && current.ownerRef === owner.ownerRef && current.accountGeneration === owner.accountGeneration
            && current.connectionGeneration === owner.connectionGeneration) {
            app.ports.dmOpenFailed.send({ peer: req.peer, messageId: req.messageId, keyChanged: false });
          }
        });
    });

    /* The runtime publishes device keys itself (`dmPublishKey` is not
       wired), and the Account panel's manual publish gets empty legs, so
       Elm stays silent rather than advertising a key this side never has. */
    if (app.ports.e2eeDeviceIdentityRequest) {
      app.ports.e2eeDeviceIdentityRequest.subscribe(function () {
        try { app.ports.e2eeDeviceIdentity.send({ deviceId: "", publicKey: "" }); } catch (err) { /* port gone */ }
      });
    }
  }

  global.OnyxPorts = {
    pingKeepalive: {
      create: createPingKeepalive,
      idleMs: PING_IDLE_MS,
      timeoutMs: PONG_TIMEOUT_MS
    },
    nodeProbe: {
      selectBest: selectBestNode,
      ping: pingNode,
      pickFastest: pickFastestNode,
      random: randomNode,
      timeoutMs: NODES_PROBE_TIMEOUT_MS,
      maxConcurrency: NODES_MAX_CONCURRENCY
    },
    uploadBridge: {
      send: uploadSendFile,
      preview: previewGet,
      maxBytes: UPLOAD_BRIDGE_MAX_BYTES,
      previewTimeoutMs: PREVIEW_TIMEOUT_MS,
      uploadTimeoutMs: UPLOAD_TIMEOUT_MS
    },
    publicFeed: {
      fetch: fetchPublicFeed,
      maxBytes: PUBLIC_FEED_MAX_BYTES,
      timeoutMs: PUBLIC_FEED_TIMEOUT_MS
    },
    clipboard: {
      copy: copyTextToClipboard,
      legacyCopy: legacyCopyText
    },
    savedSearches: savedSearches,
    voiceFeed: {
      blank: voiceFeedBlank,
      next: voiceFeedNext
    },
    wire: wire,
    VAULT_KEEP: VAULT_KEEP,
    createAttributionIdentity: createAttributionIdentity,
    wireAttribution: wireAttribution,
    normalizeRuntimeLine: normalizeRuntimeLine,
    memKV: memKV
  };
  /* The SASL holder keeps the typed password for the exchange. It is never
     published on the page global (any main-world script could call
     `plainPayload`). Only a window-less loader (the node smokes) gets a
     test handle; a browser always has `window` when this classic script runs. */
  if (typeof window === "undefined" && typeof document === "undefined") {
    var sasl = createSaslHolder();
    Object.defineProperty(global.OnyxPorts, "__saslForTest", {
      enumerable: false,
      value: {
        createHolder: createSaslHolder,
        setCredentials: sasl.setCredentials,
        clearCredentials: sasl.clearCredentials,
        plainPayload: sasl.plainPayload,
        scramFirst: sasl.scramFirst,
        scramNext: sasl.scramNext,
        scramFinal: sasl.scramFinal,
        scramVerify: sasl.scramVerify,
        equal: scramEqual,
        timeoutMs: SASL_TIMEOUT_MS,
      },
    });
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports.OnyxPorts = global.OnyxPorts;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
