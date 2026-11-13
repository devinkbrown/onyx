/* Translation bridge smoke test — the `translateRequest` port mirrors
   `BrowserTranslatorAdapter` (the browser Translator API behind a
   request/result pair; an absent API reports unavailable so callers
   surface it instead of failing silently), and `translationConfig`
   reports availability plus the stored target and browser fallback.
   Run with:
     node --test elm/translate.smoke.mjs
   (from the repo root). Needs the repo jsdom devDependency. */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
require("./ports.js");
const { wire } = globalThis.OnyxPorts;

const stub = () => ({ subscribe() {}, send() {} });

function harness({ translator, storedTarget, detector } = {}) {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", { url: "https://example.test/", pretendToBeVisual: true });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  if (translator === null) {
    delete dom.window.Translator;
  } else if (translator) {
    dom.window.Translator = translator;
  }
  if (detector === null) {
    delete dom.window.LanguageDetector;
  } else {
    dom.window.LanguageDetector = detector || fakeDetector({});
  }
  if (storedTarget !== undefined) {
    dom.window.localStorage.setItem("onyx:translation-target", storedTarget);
  }
  let config = null;
  const requests = [];
  let resultHandler = null;
  let targetSave = null;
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
    translationConfig: { send(payload) { config = payload; } },
    translateRequest: { subscribe(fn) { requests.push(fn); } },
    translateResult: { send(payload) { if (resultHandler) resultHandler(payload); } },
    translationTargetSave: { subscribe(fn) { targetSave = fn; } },
  };
  wire({ ports });
  assert.equal(typeof targetSave, "function");
  return { dom, requests, getConfig: () => config, onResult: (fn) => { resultHandler = fn; }, saveTarget: targetSave };
}

function cleanup(h) {
  h.dom.window.close();
  delete globalThis.window;
  delete globalThis.document;
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/* Mirrors the Translator API contract: sourceLanguage and targetLanguage
   are both required members of TranslatorCreateOptions. */
const fakeTranslator = (map, log = { created: [], destroyed: [], availability: [] }, availability = "available") => ({
  log,
  availability: async (options) => { log.availability.push(options); return availability; },
  create: async (options) => {
    if (!options || typeof options.sourceLanguage !== "string" || typeof options.targetLanguage !== "string") {
      throw new TypeError("Translator.create: sourceLanguage and targetLanguage are required");
    }
    log.created.push(`${options.sourceLanguage}>${options.targetLanguage}`);
    return {
      options,
      translate: async (text) => map[text] ?? `${text}::${options.targetLanguage}`,
      destroy: () => { log.destroyed.push(`${options.sourceLanguage}>${options.targetLanguage}`); },
    };
  },
});

function fakeDetector(byText, fallback = "es") {
  return {
    create: async () => ({
      detect: async (text) => [{ detectedLanguage: byText[text] ?? fallback, confidence: 0.9 }],
    }),
  };
}

test("config reports availability, stored target, and browser fallback", async () => {
  const h = harness({ translator: fakeTranslator({}), storedTarget: "pt-BR" });
  try {
    await tick();
    assert.equal(h.getConfig().available, true);
    assert.equal(h.getConfig().target, "pt");
    assert.equal(typeof h.getConfig().browserLang, "string");
  } finally {
    cleanup(h);
  }
});

test("absent API reports unavailable", async () => {
  const h = harness({ translator: null });
  try {
    await tick();
    assert.equal(h.getConfig().available, false);
  } finally {
    cleanup(h);
  }
});

test("requests translate through the browser API and echo the request", async () => {
  const translator = fakeTranslator({ hola: "hello" });
  const h = harness({ translator, detector: fakeDetector({ hola: "es" }) });
  try {
    let result = null;
    h.onResult((payload) => { result = payload; });
    assert.equal(h.requests.length, 1);
    h.requests[0]({ msgid: "m1", lang: "en", source: "hola", text: "hola", targetLang: "en" });
    await tick();
    await tick();
    assert.equal(result.ok, true);
    assert.equal(result.text, "hello");
    assert.equal(result.msgid, "m1");
    assert.equal(result.lang, "en");
    assert.equal(result.source, "hola");
    assert.deepEqual(translator.log.created, ["es>en"], "create receives the detected source and the target");
    assert.deepEqual(translator.log.availability, [{ sourceLanguage: "es", targetLanguage: "en" }]);
  } finally {
    cleanup(h);
  }
});

test("translators are cached per language pair and destroyed on eviction", async () => {
  const translator = fakeTranslator({});
  const langs = { a: "es", b: "fr", c: "de", d: "it", e: "ja" };
  const h = harness({ translator, detector: fakeDetector(langs) });
  try {
    const results = [];
    h.onResult((payload) => results.push(payload));
    const ask = async (text, i) => {
      h.requests[0]({ msgid: `m${i}`, lang: "en", source: text, text, targetLang: "en" });
      for (let k = 0; k < 6; k += 1) await tick();
    };
    await ask("a", 1);
    await ask("a", 2);
    assert.deepEqual(translator.log.created, ["es>en"], "a repeat pair reuses one instance");
    await ask("b", 3);
    await ask("c", 4);
    await ask("d", 5);
    assert.deepEqual(translator.log.destroyed, []);
    await ask("e", 6);
    assert.deepEqual(translator.log.destroyed, ["es>en"], "the least recently used pair is destroyed");
    assert.ok(results.every((r) => r.ok === true));
    assert.equal(results.length, 6);
  } finally {
    cleanup(h);
  }
});

test("no detector, unavailable pairs and same-language text are handled", async () => {
  const noDetector = harness({ translator: fakeTranslator({}), detector: null });
  try {
    let result = null;
    noDetector.onResult((payload) => { result = payload; });
    noDetector.requests[0]({ msgid: "x1", lang: "en", source: "hola", text: "hola", targetLang: "en" });
    for (let k = 0; k < 6; k += 1) await tick();
    assert.equal(result.ok, false);
  } finally {
    cleanup(noDetector);
  }

  const unavailable = fakeTranslator({}, undefined, "unavailable");
  const h2 = harness({ translator: unavailable, detector: fakeDetector({}, "es") });
  try {
    let result = null;
    h2.onResult((payload) => { result = payload; });
    h2.requests[0]({ msgid: "x2", lang: "en", source: "hola", text: "hola", targetLang: "en" });
    for (let k = 0; k < 6; k += 1) await tick();
    assert.equal(result.ok, false);
    assert.deepEqual(unavailable.log.created, [], "never creates an unavailable pair");
  } finally {
    cleanup(h2);
  }

  const same = fakeTranslator({});
  const h3 = harness({ translator: same, detector: fakeDetector({}, "en-US") });
  try {
    let result = null;
    h3.onResult((payload) => { result = payload; });
    h3.requests[0]({ msgid: "x3", lang: "en", source: "hello", text: "hello", targetLang: "en" });
    for (let k = 0; k < 6; k += 1) await tick();
    assert.equal(result.ok, true);
    assert.equal(result.text, "hello");
    assert.deepEqual(same.log.created, [], "same-language text needs no model");
  } finally {
    cleanup(h3);
  }
});

test("target saves persist to the onyx key", async () => {
  const h = harness({ translator: null });
  try {
    h.saveTarget({ target: "fr" });
    assert.equal(h.dom.window.localStorage.getItem("onyx:translation-target"), "fr");
  } finally {
    cleanup(h);
  }
});

test("requests without an API report failure with the echo intact", async () => {
  const h = harness({ translator: null });
  try {
    let result = null;
    h.onResult((payload) => { result = payload; });
    h.requests[0]({ msgid: "m9", lang: "en", source: "hola", text: "hola", targetLang: "en" });
    await tick();
    assert.equal(result.ok, false);
    assert.equal(result.msgid, "m9");
    assert.equal(result.source, "hola");
  } finally {
    cleanup(h);
  }
});
