import { describe, expect, it } from "vitest";
import { createMonoResampler } from "./resample.js";

describe("mono resampler", () => {
  it("identity rate passes samples through (one lookahead sample held)", () => {
    const r = createMonoResampler(48_000);
    const out = r.push(Float32Array.from([0, 0.5, -0.5, 1]));
    expect([...out]).toEqual([0, 0.5, -0.5]);
    expect([...r.push(Float32Array.from([0.25]))]).toEqual([1]);
  });

  it("upsamples 44100 to about 48000 over a second of audio", () => {
    const r = createMonoResampler(44_100);
    let produced = 0;
    // 345 render quanta of 128 samples at 44.1k ≈ 1.002 s.
    for (let block = 0; block < 345; block++) {
      produced += r.push(new Float32Array(128).fill(0.25)).length;
    }
    expect(produced).toBeGreaterThan(47_900);
    expect(produced).toBeLessThan(48_200);
  });

  it("downsamples 96000 by half", () => {
    const r = createMonoResampler(96_000);
    const out = r.push(Float32Array.from([0, 1, 0, -1, 0, 1]));
    expect([...out]).toEqual([0, 0, 0]);
  });

  it("clamps out-of-range input and guards a bogus rate", () => {
    const r = createMonoResampler(0);
    expect(r.ratio).toBe(1);
    expect([...r.push(Float32Array.from([2, -2]))]).toEqual([1]);
  });
});
