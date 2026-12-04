// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Streaming mono linear resampler for capture contexts whose actual
 * sample rate differs from the 48 kHz CadenceVox encoder rate.
 *
 * iOS Safari may run an AudioContext at the hardware rate (44100 Hz,
 * or a Bluetooth route rate) despite a 48000 Hz request. Feeding those
 * samples to the encoder as if they were 48 kHz shifts pitch and
 * frame timing; resampling on capture keeps the wire format fixed.
 */
export interface MonoResampler {
  push(input: ArrayLike<number>): Float32Array;
  readonly ratio: number;
}

export function createMonoResampler(sourceRate: number, targetRate = 48_000): MonoResampler {
  const ratio = sourceRate > 0 && targetRate > 0 ? sourceRate / targetRate : 1;
  let queue: number[] = [];
  let read = 0;
  return {
    ratio,
    push(input) {
      for (let index = 0; index < input.length; index++) {
        const value = input[index] ?? 0;
        queue.push(value < -1 ? -1 : value > 1 ? 1 : value);
      }
      const out: number[] = [];
      while (read + 1 < queue.length) {
        const at = Math.floor(read);
        const frac = read - at;
        out.push((queue[at] ?? 0) * (1 - frac) + (queue[at + 1] ?? 0) * frac);
        read += ratio;
      }
      const whole = Math.floor(read);
      if (whole > 0) {
        queue = queue.slice(whole);
        read -= whole;
      }
      return Float32Array.from(out);
    },
  };
}
