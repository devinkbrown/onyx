/* Lightbox dialog focus smoke test — the ports bridge mirrors
   `createDialogFocus` for `MessageImageLightbox`: while the
   `.shell-msg-lightbox-dialog` is mounted Tab cycles inside it,
   mounting moves focus into the dialog, and unmounting returns
   focus to the opener. Scroll lock and background isolation stay
   later slices.
   Run with:
     node --test elm/lightboxFocus.smoke.mjs
   (from the repo root). Needs the repo jsdom devDependency. */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
require("./ports.js");
const { wire } = globalThis.OnyxPorts;

const stub = () => ({ subscribe() {}, send() {} });

function harness() {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", { pretendToBeVisual: true });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  // Explicit stubs only: a catch-all stub would mark every optional
  // port present and start background work the harness never settles.
  const ports = {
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
    transcriptDownload: stub(),
    mediaSave: stub(),
  };
  wire({ ports });
  return dom;
}

function cleanup(dom) {
  dom.window.close();
  delete globalThis.window;
  delete globalThis.document;
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function keydown(dom, target, key, opts = {}) {
  const event = new dom.window.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    shiftKey: !!opts.shiftKey,
    isComposing: !!opts.composing,
  });
  target.dispatchEvent(event);
}

/* Mount the oracle-shaped dialog: trigger stays in the body, the
   dialog carries Save/Close like the Elm `mediaLightboxDialog`. */
function mount(dom) {
  const document = dom.window.document;
  const trigger = document.createElement("button");
  trigger.id = "trigger";
  trigger.textContent = "Open image";
  document.body.appendChild(trigger);
  trigger.focus();
  const box = document.createElement("div");
  box.className = "shell-msg-lightbox";
  const dialog = document.createElement("div");
  dialog.className = "shell-msg-lightbox-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("tabindex", "-1");
  const save = document.createElement("button");
  save.textContent = "Save";
  const close = document.createElement("button");
  close.textContent = "Close";
  dialog.appendChild(save);
  dialog.appendChild(close);
  box.appendChild(dialog);
  document.body.appendChild(box);
  return { trigger, box, dialog, save, close };
}

test("mounting moves focus in and unmounting returns it", async () => {
  const dom = harness();
  try {
    const { trigger, box, dialog } = mount(dom);
    await tick();
    assert.equal(dom.window.document.activeElement, dialog);
    box.remove();
    await tick();
    assert.equal(dom.window.document.activeElement, trigger);
  } finally {
    cleanup(dom);
  }
});

test("mounting isolates the background and locks scroll", async () => {
  const dom = harness();
  try {
    const document = dom.window.document;
    const { trigger, box } = mount(dom);
    await tick();
    assert.equal(document.body.style.overflow, "hidden");
    assert.equal(trigger.getAttribute("aria-hidden"), "true");
    assert.equal(box.getAttribute("aria-hidden"), null);
    box.remove();
    await tick();
    assert.equal(document.body.style.overflow, "");
    assert.equal(trigger.getAttribute("aria-hidden"), null);
  } finally {
    cleanup(dom);
  }
});

test("Tab cycles at the dialog edges", async () => {
  const dom = harness();
  try {
    const { dialog, save, close } = mount(dom);
    await tick();
    assert.equal(dom.window.document.activeElement, dialog);
    close.focus();
    keydown(dom, close, "Tab");
    assert.equal(dom.window.document.activeElement, save);
    save.focus();
    keydown(dom, save, "Tab", { shiftKey: true });
    assert.equal(dom.window.document.activeElement, close);
    save.focus();
    keydown(dom, save, "Tab");
    assert.equal(dom.window.document.activeElement, save);
  } finally {
    cleanup(dom);
  }
});

test("outside targets and claimed events never trap", async () => {
  const dom = harness();
  try {
    const document = dom.window.document;
    const { close } = mount(dom);
    await tick();
    const outside = document.createElement("button");
    outside.textContent = "elsewhere";
    document.body.appendChild(outside);
    outside.focus();
    keydown(dom, outside, "Tab");
    assert.equal(document.activeElement, outside);
    close.focus();
    keydown(dom, close, "Tab", { composing: true });
    assert.equal(document.activeElement, close);
    keydown(dom, close, "Enter");
    assert.equal(document.activeElement, close);
  } finally {
    cleanup(dom);
  }
});

test("client sheets isolate nested app chrome, trap focus, and restore existing attributes", async () => {
  const dom = harness();
  try {
    const document = dom.window.document;
    const app = document.createElement('div');
    const chrome = document.createElement('div');
    chrome.setAttribute('aria-hidden', 'false');
    chrome.inert = false;
    const trigger = document.createElement('button');
    chrome.appendChild(trigger);
    app.appendChild(chrome);
    document.body.appendChild(app);
    trigger.focus();
    const veil = document.createElement('div');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const first = document.createElement('button');
    const last = document.createElement('button');
    dialog.append(first, last);
    veil.appendChild(dialog);
    app.appendChild(veil);
    await tick();
    assert.equal(document.activeElement, dialog);
    assert.equal(chrome.getAttribute('aria-hidden'), 'true');
    assert.equal(chrome.inert, true);
    last.focus();
    keydown(dom, last, 'Tab');
    assert.equal(document.activeElement, first);
    veil.remove();
    await tick();
    assert.equal(document.activeElement, trigger);
    assert.equal(chrome.getAttribute('aria-hidden'), 'false');
    assert.equal(chrome.inert, false);
  } finally { cleanup(dom); }
});

test("closing a nested modal restores the parent control and then the original opener", async () => {
  const dom = harness();
  try {
    const { trigger, box, save } = mount(dom);
    await tick();
    save.focus();
    const nested = document.createElement('div');
    nested.innerHTML = '<div role="dialog" aria-modal="true"><button>Close</button></div>';
    dom.window.document.body.appendChild(nested);
    await tick();
    assert.equal(dom.window.document.activeElement, nested.firstElementChild);
    nested.remove();
    await tick();
    assert.equal(dom.window.document.activeElement, save);
    box.remove();
    await tick();
    assert.equal(dom.window.document.activeElement, trigger);
  } finally { cleanup(dom); }
});

test("Escape closes the highest visual modal rather than a later background sheet", async () => {
  const dom = harness();
  try {
    const { box, dialog, close } = mount(dom);
    box.style.zIndex = '90';
    close.setAttribute('aria-label', 'Close image');
    let closed = 0;
    close.addEventListener('click', () => { closed += 1; box.remove(); });
    const background = document.createElement('div');
    background.style.zIndex = '60';
    background.innerHTML = '<div role="dialog" aria-modal="true"><button aria-label="Close pins">Close</button></div>';
    dom.window.document.body.appendChild(background);
    await tick();
    assert.equal(dom.window.document.activeElement, dialog);
    keydown(dom, dialog, 'Escape');
    await tick();
    assert.equal(closed, 1);
    assert.equal(background.isConnected, true);
    assert.equal(dom.window.document.activeElement, background.firstElementChild);
  } finally { cleanup(dom); }
});

test("private modal that synchronously focuses an input keeps input focus and restores opener on close", async () => {
  const dom = harness();
  try {
    const document = dom.window.document;
    const { box, save } = mount(dom);
    await tick();
    save.focus();
    const host = document.createElement("div");
    host.id = "onyx-private-account-security";
    const dialog = document.createElement("section");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.__onyxReturnFocus = save;
    const input = document.createElement("input");
    const cancel = document.createElement("button");
    dialog.append(input, cancel);
    host.appendChild(dialog);
    document.body.appendChild(host);
    input.focus();
    await tick();
    assert.equal(document.activeElement, input);
    dialog.remove();
    await tick();
    assert.equal(document.activeElement, save);
    box.remove();
  } finally { cleanup(dom); }
});
