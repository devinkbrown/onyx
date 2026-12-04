// SPDX-License-Identifier: AGPL-3.0-or-later
import { appendFileSync } from 'node:fs';

export function record(result: Record<string, unknown>) {
  const path = process.env.ONYX_PERF_RESULT;
  if (!path) return;
  writeJsonLine(path, result);
}

export function writeJsonLine(path: string, value: unknown) {
  appendFileSync(path, `${JSON.stringify(value)}\n`);
}
