/* Shell document smoke test: runs the inline boot scripts of
   elm/index.html in a vm with a minimal DOM.
   - the boot splash and its failure screen use DOM nodes and text only
     (no innerHTML, no inline event handlers), so a strict CSP holds;
   - the endpoint registry names each URL once and the boot endpoint id is
     the runtime's resolveTarget first match.
   Run with:
     node --test elm/indexBoot.smoke.mjs
   (from the repo root). Zero dependencies beyond node itself. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const [, splashScript, bootScript] = inlineScripts;

class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.style = { cssText: "" };
    this.listeners = {};
    this.attributes = {};
    this.textContent = "";
    this.id = "";
    this.href = "";
  }
  get firstChild() { return this.children[0] ?? null; }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
  removeChild(child) { this.children = this.children.filter((c) => c !== child); return child; }
  setAttribute(name, value) {
    if (/^on/i.test(name)) throw new Error(`inline handler attribute ${name}`);
    this.attributes[name] = String(value);
  }
  set innerHTML(_value) { throw new Error("innerHTML is not allowed in the shell document"); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  text() { return [this.textContent, ...this.children.map((c) => c.text())].join(""); }
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) { const hit = child.find(predicate); if (hit) return hit; }
    return null;
  }
}

function fakeDocument() {
  const app = new FakeElement("div");
  app.id = "app";
  return {
    app,
    createElement: (tag) => new FakeElement(tag),
    getElementById(id) { return id === "app" ? app : app.find((el) => el.id === id); },
    querySelector() { return null; },
  };
}

test("the shell document has no inline event handler attributes", () => {
  assert.equal(inlineScripts.length, 3);
  assert.doesNotMatch(html, /<[a-z][^>]*\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /innerHTML\s*=/);
});

test("the boot failure screen renders untrusted detail as text and reloads via a listener", () => {
  const document = fakeDocument();
  let reloaded = 0;
  const window = { addEventListener() {} };
  runInNewContext(splashScript, {
    window, document, navigator: { userAgent: "UA" }, setTimeout: () => 0, String,
    location: { href: "https://eshmaki.me/?x=<b>", reload() { reloaded += 1; } },
  });
  const splash = document.getElementById("onyx-boot-splash");
  assert.match(splash.text(), /Loading/);
  window.__onyxShowBootError('<img src=x onerror="steal()">');
  assert.match(splash.text(), /Onyx could not start/);
  assert.match(splash.text(), /<img src=x onerror="steal\(\)">/, "detail is a text node, verbatim");
  const link = splash.find((el) => el.tagName === "a");
  assert.equal(link.textContent, "Reload");
  let prevented = false;
  link.listeners.click[0]({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(reloaded, 1);
});

async function bootWith(search) {
  let runtimeConfig = null;
  const document = fakeDocument();
  const window = {
    location: { origin: "https://eshmaki.me", search },
    localStorage: { getItem: () => null },
    fetch: async () => { throw new Error("offline"); },
    OnyxRuntime: {
      shellRef: "x",
      createBrowserRuntime: (config) => { runtimeConfig = config; return { ownerSnapshot() {}, isCurrent() { return true; } }; },
      createBrowserPlatform: () => ({}),
      loadBrowserBuildCompatibility: async () => null,
    },
  };
  const app = { ports: {} };
  runInNewContext(bootScript, {
    window, document, navigator: {}, URL, URLSearchParams, Date, JSON, Number, Math, Array, Object, String, Error, isFinite, parseFloat,
    Elm: { Main: { init: () => app } },
    OnyxPorts: { wire: () => true },
  });
  for (let i = 0; i < 20 && !runtimeConfig; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(runtimeConfig, "boot reached createBrowserRuntime");
  return runtimeConfig;
}

// Mirror of bootstrap.ts resolveTarget: the first registry entry whose
// normalised href equals the target.
function resolveTarget(config, url) {
  const canonical = new URL(url).href;
  return config.endpointRegistry.find((entry) => new URL(entry.url).href === canonical) ?? null;
}

test("the endpoint registry names each URL once and boot uses the runtime's first match", async () => {
  const config = await bootWith("");
  const hrefs = config.endpointRegistry.map((entry) => new URL(entry.url).href);
  assert.equal(new Set(hrefs).size, hrefs.length, "duplicate registry URL");
  const resolved = resolveTarget(config, config.initialUrl);
  assert.equal(config.endpointId, resolved.endpointId);
  assert.equal(config.networkId, resolved.networkId);
  for (const id of config.trustedEndpoints) {
    assert.ok(config.endpointRegistry.some((entry) => entry.endpointId === id), `trusted endpoint ${id} is registered`);
  }
});

test("a pinned custom endpoint keeps its own scope", async () => {
  const config = await bootWith("?ws=" + encodeURIComponent("wss://node.example/irc"));
  assert.equal(config.endpointId, "custom:wss://node.example/irc");
  assert.equal(config.networkId, "custom:wss://node.example/irc");
});
