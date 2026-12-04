/* Upload + preview bridge smoke test — multipart `file` field POST,
   bounded error/oversize responses, same-origin preview boundary,
   and the preview query shape, all against local HTTP servers.
   Run with:
     node --test elm/uploadBridge.smoke.mjs
   (from the repo root). Zero dependencies beyond node itself. */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";

// Hermetic loopback: sandbox proxy env (with an empty no_proxy) would
// otherwise route 127.0.0.1 through the proxy and hang the servers.
// Undici honors the bypass list per request, so setting it here suffices.
process.env.no_proxy = "127.0.0.1,localhost";
process.env.NO_PROXY = "127.0.0.1,localhost";

const require = createRequire(import.meta.url);
require("./ports.js");
const { uploadBridge } = globalThis.OnyxPorts;

assert.equal(uploadBridge.maxBytes, 65536);

function serve(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("binary")));
  });
}

test("posts the file field as multipart and returns the JSON url", async () => {
  const { server, origin } = await serve(async (req, res) => {
    assert.equal(req.method, "POST");
    const body = await readBody(req);
    assert.match(body, /name="file"; filename="a.png"/);
    assert.match(body, /PNG-DATA/);
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ path: "/uploads/a.png" }));
  });
  try {
    const file = new File(["PNG-DATA"], "a.png", { type: "image/png" });
    const outcome = await uploadBridge.send(file, `${origin}/upload`, "file");
    assert.equal(outcome.ok, true);
    assert.equal(outcome.status, 201);
    assert.match(outcome.contentType, /application\/json/);
    assert.deepEqual(JSON.parse(outcome.body), { path: "/uploads/a.png" });
  } finally {
    server.close();
  }
});

test("non-2xx uploads report status without a body", async () => {
  const { server, origin } = await serve(async (req, res) => {
    res.writeHead(413, { "content-type": "text/plain" });
    res.end("too big");
  });
  try {
    const outcome = await uploadBridge.send(new Blob(["x"]), `${origin}/upload`, "file");
    assert.equal(outcome.ok, false);
    assert.equal(outcome.status, 413);
    assert.equal(outcome.body, "");
  } finally {
    server.close();
  }
});

test("oversize bodies fail closed", async () => {
  const { server, origin } = await serve(async (req, res) => {
    res.writeHead(200, {
      "content-type": "application/json",
      "content-length": String(70000),
    });
    res.end(JSON.stringify({ url: "/uploads/a.png" }));
  });
  try {
    const outcome = await uploadBridge.send(new Blob(["x"]), `${origin}/upload`, "file");
    assert.equal(outcome.ok, false);
    assert.equal(outcome.body, "");
  } finally {
    server.close();
  }
});

test("preview fetches the same-origin endpoint with the url query", async () => {
  const { server, origin } = await serve(async (req, res) => {
    assert.match(req.url, /^\/linkpreview\?url=https%3A%2F%2Fexample\.test%2Fa$/);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ title: "Example", url: "https://example.test/a" }));
  });
  try {
    const outcome = await uploadBridge.preview(
      `${origin}/linkpreview`,
      "https://example.test/a",
      undefined,
      origin
    );
    assert.equal(outcome.ok, true);
    assert.equal(JSON.parse(outcome.body).title, "Example");
  } finally {
    server.close();
  }
});

test("preview refuses cross-origin endpoints", async () => {
  const outcome = await uploadBridge.preview(
    "https://evil.example/linkpreview",
    "https://example.test/a",
    undefined,
    "http://127.0.0.1:9"
  );
  assert.equal(outcome.ok, false);
});

test("preview settles as a failure when the backend stalls", async () => {
  assert.equal(uploadBridge.previewTimeoutMs, 10000);
  let seenSignal = null;
  const stalled = (_url, init) => {
    seenSignal = init && init.signal;
    return new Promise(() => {});
  };
  const started = Date.now();
  const outcome = await uploadBridge.preview("/linkpreview", "https://example.test/a", stalled, "http://127.0.0.1:9", 30);
  assert.deepEqual(outcome, { ok: false, status: 0, body: "" });
  assert.ok(Date.now() - started < 2000, "settles at the timeout, not never");
  assert.ok(seenSignal, "the fetch receives an abort signal");
  assert.equal(seenSignal.aborted, true, "the stalled request is aborted");
});

test("a fast preview is not cut short by the timeout", async () => {
  const quick = () => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve("{}") });
  const outcome = await uploadBridge.preview("/linkpreview", "https://example.test/a", quick, "http://127.0.0.1:9", 5000);
  assert.deepEqual(outcome, { ok: true, status: 200, body: "{}" });
});

/* Wired upload path: fake picker + fake XHR, so the timeout and the
   held-File release are observed through the real ports. */
function uploadHarness() {
  const handlers = {};
  const done = [];
  const xhrs = [];
  const mounted = [];
  const picked = [];
  const stub = () => ({ subscribe() {}, send() {} });
  const ports = {
    wsConnect: stub(), wsSend: stub(), wsClose: stub(), vaultPut: stub(), vaultGet: stub(),
    passkeyCreate: stub(), passkeyGet: stub(), passkeySettleRequest: stub(),
    dmSealRequest: stub(), dmOpenRequest: stub(), dmPublishKey: stub(),
    roomSealRequest: stub(), roomOpenRequest: stub(), groupControlInstall: stub(), groupDirectoryDerive: stub(),
    guidesProgressRequest: stub(), guidesProgressStore: stub(), blocklistsSave: stub(), transcriptDownload: stub(),
    uploadPick: { subscribe(fn) { handlers.pick = fn; } },
    uploadPicked: { send(value) { picked.push(value); } },
    uploadSend: { subscribe(fn) { handlers.send = fn; } },
    uploadProgress: { send() {} },
    uploadDone: { send(v) { done.push(v); } },
  };
  const files = [{ name: "a.png", size: 3, type: "image/png" }, { name: "b.png", size: 4, type: "image/png" }];
  globalThis.window = { addEventListener() {} };
  globalThis.document = {
    querySelector: () => null,
    createElement() {
      const picker = {
        setAttribute() {},
        click() {
          assert.ok(mounted.includes(picker), "the picker belongs to the document before it opens");
          if (!picker.defer) { picker.files = files; picker.onchange(); }
        },
        remove() { mounted.splice(mounted.indexOf(picker), 1); },
      };
      return picker;
    },
    body: { appendChild(picker) { mounted.push(picker); } },
  };
  globalThis.FormData = class { append() {} };
  globalThis.XMLHttpRequest = class {
    constructor() { this.upload = {}; this.status = 0; this.responseText = ""; xhrs.push(this); }
    open(method, url) { this.method = method; this.url = url; }
    getResponseHeader() { return "application/json"; }
    send(form) { this.sent = form; }
  };
  globalThis.OnyxPorts.wire({ ports });
  return { handlers, done, xhrs, files, mounted, picked };
}

function uploadCleanup() {
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.XMLHttpRequest;
}

test("a canceled mounted picker stages nothing and can be reopened", () => {
  const h = uploadHarness();
  try {
    const create = globalThis.document.createElement;
    globalThis.document.createElement = () => Object.assign(create(), { defer: true });
    h.handlers.pick({ key: "cancelled" });
    assert.equal(h.mounted.length, 1);
    h.mounted[0].oncancel();
    assert.deepEqual(h.mounted, []);
    assert.deepEqual(h.picked, []);

    globalThis.document.createElement = create;
    h.handlers.pick({ key: "reopened" });
    assert.deepEqual(h.mounted, []);
    assert.equal(h.picked.at(-1).key, "reopened");
    assert.equal(h.picked.at(-1).files.length, 2);
  } finally {
    uploadCleanup();
  }
});

test("XHR uploads carry a timeout that settles as a failure", async () => {
  const h = uploadHarness();
  try {
    h.handlers.pick({ key: "k1", multiple: true });
    h.handlers.send({ key: "k1", endpoint: "/upload", fieldName: "file", index: 0 });
    assert.equal(h.xhrs.length, 1);
    assert.equal(h.xhrs[0].timeout, uploadBridge.uploadTimeoutMs);
    assert.equal(uploadBridge.uploadTimeoutMs, 120000);
    assert.equal(typeof h.xhrs[0].ontimeout, "function");
    h.xhrs[0].ontimeout();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(h.done.length, 1);
    assert.equal(h.done[0].ok, false);
    assert.equal(h.done[0].status, 0);
  } finally {
    uploadCleanup();
  }
});

test("held Files are released on every settle, success or failure", async () => {
  const h = uploadHarness();
  try {
    h.handlers.pick({ key: "k2", multiple: true });
    const finish = async (index, status) => {
      const count = h.xhrs.length;
      h.handlers.send({ key: "k2", endpoint: "/upload", fieldName: "file", index });
      assert.equal(h.xhrs.length, count + 1, `index ${index} still has a held File to post`);
      const xhr = h.xhrs[h.xhrs.length - 1];
      xhr.status = status;
      xhr.responseText = status === 200 ? '{"url":"/u/x"}' : "";
      xhr.onload();
      await new Promise((r) => setTimeout(r, 0));
      return xhr;
    };
    const strayFails = async (index) => {
      const before = h.xhrs.length;
      h.handlers.send({ key: "k2", endpoint: "/upload", fieldName: "file", index });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(h.xhrs.length, before, `no request once index ${index} is released`);
      assert.equal(h.done[h.done.length - 1].ok, false);
    };
    // Index 1 fails: Elm has no resend from a failed attachment, so the
    // File is released at once and a stray resend never reaches the network.
    await finish(1, 500);
    await strayFails(1);
    // Index 0 uploads and is released too.
    await finish(0, 200);
    await strayFails(0);
    assert.deepEqual(h.done.map((d) => [d.index, d.ok]), [[1, false], [1, false], [0, true], [0, false]]);
  } finally {
    uploadCleanup();
  }
});
