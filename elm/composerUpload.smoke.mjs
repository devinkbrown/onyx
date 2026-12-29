import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("./ports.js");
const { wire } = globalThis.OnyxPorts;

test("composer drag-and-drop and image paste stage files through uploadPicked", () => {
  const listeners = new Map();
  const staged = [];
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  globalThis.document = {
    body: { appendChild() {}, classList: { add() {}, remove() {}, toggle() {} } },
    documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} }, classList: { add() {}, remove() {}, toggle() {} } },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((entry) => entry !== fn));
    },
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  const winListeners = new Map();
  globalThis.window = {
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      winListeners.set(type, list.filter((entry) => entry !== fn));
    },
  };
  let disposedFn = null;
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
      groupDirectoryDerive: stub(),
      groupControlInstall: stub(),
      uploadPick: stub(),
      uploadSend: stub(),
      uploadPicked: { send(payload) { staged.push(payload); } },
    },
  };
  try {
    wire(app, { runtime: { onDispose(fn) { disposedFn = fn; } } });
    const classes = new Set();
    const form = {
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
      },
      contains() { return false; },
    };
    const composerTarget = { id: "onyx-composer-input", closest(sel) { return sel === ".onyx-composer" ? form : null; } };
    let prevented = false;
    for (const fn of listeners.get("dragover") || []) {
      fn({ target: composerTarget, dataTransfer: { types: ["Files"] }, preventDefault() { prevented = true; } });
    }
    assert.equal(prevented, true);
    assert.equal(classes.has("is-drag-over"), true);

    for (const fn of listeners.get("drop") || []) {
      fn({
        target: composerTarget,
        dataTransfer: { files: [{ name: "notes.txt", size: 42, type: "text/plain" }] },
        preventDefault() {},
      });
    }
    assert.equal(classes.has("is-drag-over"), false);
    assert.equal(staged.length, 1);
    assert.equal(staged[0].files[0].name, "notes.txt");
    assert.match(staged[0].key, /^drop-/);

    let pastePrevented = false;
    for (const fn of listeners.get("paste") || []) {
      fn({
        target: composerTarget,
        clipboardData: {
          items: [{ kind: "file", type: "image/png", getAsFile() { return { name: "", size: 120, type: "image/png" }; } }],
        },
        preventDefault() { pastePrevented = true; },
      });
    }
    assert.equal(pastePrevented, true);
    assert.equal(staged.length, 2);
    assert.equal(staged[1].files[0].name, "pasted-image.png");
    assert.equal(staged[1].files[0].mime, "image/png");

    let textPrevented = false;
    for (const fn of listeners.get("paste") || []) {
      fn({
        target: composerTarget,
        clipboardData: { items: [{ kind: "string", type: "text/plain" }] },
        preventDefault() { textPrevented = true; },
      });
    }
    assert.equal(textPrevented, false);
    assert.equal(staged.length, 2);

    assert.equal(typeof disposedFn, "function");
    disposedFn();
    assert.equal((listeners.get("drop") || []).length, 0);
    assert.equal((listeners.get("paste") || []).length, 0);
    assert.equal((winListeners.get("online") || []).length, 0);
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});
