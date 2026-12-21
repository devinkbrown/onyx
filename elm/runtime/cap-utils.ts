// SPDX-License-Identifier: AGPL-3.0-or-later
const CAP_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'metadata-2': ['metadata-2', 'draft/metadata-2'],
  'draft/metadata-2': ['metadata-2', 'draft/metadata-2'],
  multiline: ['multiline', 'draft/multiline'],
  'draft/multiline': ['multiline', 'draft/multiline'],
  chathistory: ['chathistory', 'draft/chathistory'],
  'draft/chathistory': ['chathistory', 'draft/chathistory'],
  'read-marker': ['read-marker', 'draft/read-marker'],
  'draft/read-marker': ['read-marker', 'draft/read-marker'],
  'channel-rename': ['channel-rename', 'draft/channel-rename'],
  'draft/channel-rename': ['channel-rename', 'draft/channel-rename'],
  'no-implicit-names': ['no-implicit-names', 'draft/no-implicit-names'],
  'draft/no-implicit-names': ['no-implicit-names', 'draft/no-implicit-names'],
  typing: ['typing', 'draft/typing'],
  'draft/typing': ['typing', 'draft/typing'],
  react: ['react', 'draft/react'],
  'draft/react': ['react', 'draft/react'],
  reply: ['reply', 'draft/reply'],
  'draft/reply': ['reply', 'draft/reply'],
  'message-editing': ['message-editing', 'draft/message-editing'],
  'draft/message-editing': ['message-editing', 'draft/message-editing'],
  'message-redaction': ['message-redaction', 'draft/message-redaction'],
  'draft/message-redaction': ['message-redaction', 'draft/message-redaction'],
});

export function capabilitySpellings(name: string): readonly string[] {
  return CAP_ALIASES[name] ?? [name];
}

export function hasNegotiatedCapability(negotiated: ReadonlySet<string>, name: string): boolean {
  return capabilitySpellings(name).some(candidate => negotiated.has(candidate));
}
