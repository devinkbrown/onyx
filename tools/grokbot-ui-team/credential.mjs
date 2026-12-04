// Runtime-only credential loading for the isolated Onyx Grokbot session.
// The secret is read into memory and never returned in status, receipts, or logs.
import fs from 'node:fs';
import path from 'node:path';

export const GROKBOT_CREDENTIAL_FILE = '/home/kain/.config/cursor/auth.json';

function fail(condition, code) {
  if (!condition) throw new Error(code);
}

export function configuredCredentialFile(env = process.env) {
  const value = String(env.ONYX_GROKBOT_CREDENTIAL_FILE ?? '').trim();
  return value ? path.resolve(value) : '';
}

export function loadGrokBotAccessToken(env = process.env) {
  const filename = configuredCredentialFile(env);
  fail(filename === GROKBOT_CREDENTIAL_FILE, 'GROKBOT_CREDENTIAL_SOURCE');
  const stat = fs.statSync(filename);
  fail(stat.isFile(), 'GROKBOT_CREDENTIAL_FILE');
  fail((stat.mode & 0o077) === 0, 'GROKBOT_CREDENTIAL_PERMISSIONS');
  const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const accessToken = parsed?.accessToken;
  fail(typeof accessToken === 'string' && accessToken.trim(), 'GROKBOT_ACCESS_TOKEN');
  return { credentialFile: filename, accessToken };
}
