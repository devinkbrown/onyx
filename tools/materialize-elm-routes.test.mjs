import { describe, expect, it } from 'vitest';
import {
  ELM_ROUTE_ENTRYPOINTS,
  buildSitemapXml,
  stampElmNotFoundMetadata,
  stampElmRouteMetadata,
} from './materialize-elm-routes.mjs';

const SAMPLE_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<title>Onyx</title>
<meta name="description" content="Base" />
<link rel="canonical" href="https://eshmaki.me/" />
<meta property="og:type" content="website" />
<meta property="og:title" content="Onyx" />
<meta property="og:description" content="Base" />
<meta property="og:url" content="https://eshmaki.me/" />
<meta name="twitter:title" content="Onyx" />
<meta name="twitter:description" content="Base" />
</head><body><noscript><p>Enable JS</p></noscript></body></html>`;

describe('materialize-elm-routes', () => {
  it('stampElmRouteMetadata stamps title, canonical, og, twitter, and route-specific noscript', () => {
    const entry = ELM_ROUTE_ENTRYPOINTS.find((e) => e.route === 'stats');
    expect(entry).toBeDefined();
    const out = stampElmRouteMetadata(SAMPLE_HTML, entry);
    expect(out).toMatch(/<link rel="canonical" href="https:\/\/eshmaki\.me\/stats\/" \/>/);
    expect(out).toMatch(/<noscript><main[\s\S]*<h1>Onyx stats/);
    expect(out).toMatch(/href="\/guides\/"/);
  });

  it('stampElmNotFoundMetadata stamps 404 OG/twitter tags, removes canonical/og:url, and sets noindex', () => {
    const out = stampElmNotFoundMetadata(SAMPLE_HTML);
    expect(out).toMatch(/<meta property="og:title" content="Onyx — page not found" \/>/);
    expect(out).toMatch(/<meta name="twitter:title" content="Onyx — page not found" \/>/);
    expect(out).not.toMatch(/rel="canonical"/);
    expect(out).not.toMatch(/property="og:url"/);
    expect(out).toMatch(/<meta name="robots" content="noindex, nofollow" \/>/);
  });

  it('buildSitemapXml includes canonical public routes including stats, reference, and appearance', () => {
    const xml = buildSitemapXml();
    expect(xml).toMatch(/<loc>https:\/\/eshmaki\.me\/<\/loc>/);
    expect(xml).toMatch(/<loc>https:\/\/eshmaki\.me\/stats\/<\/loc>/);
    expect(xml).toMatch(/<loc>https:\/\/eshmaki\.me\/reference\/<\/loc>/);
    expect(xml).toMatch(/<loc>https:\/\/eshmaki\.me\/appearance\/<\/loc>/);
    expect(xml).not.toMatch(/\/install\//);
    expect(xml).not.toMatch(/\/app\//);
  });
});
