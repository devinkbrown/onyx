import { buildMultilineLines, planMultilineBatches, type MultilineLimits } from '../../src/lib/irc/multiline';
import { formatTaggedLine } from '../../src/lib/irc/parser';
import type { SendAcceptanceSemanticShape } from './send-acceptance-registry';

type ChatDispatchPlan = {
  readonly lines: readonly string[];
  readonly semanticShape: Exclude<SendAcceptanceSemanticShape, 'memo'>;
};

export function planChatDispatch(
  target: string,
  body: string,
  tags: Record<string, string>,
  multilineLimits: MultilineLimits | null,
): ChatDispatchPlan | null {
  if (/[\r\0]/u.test(body)) return null;

  const parts = body.includes('\n') ? body.split('\n').filter((line) => line.trim().length > 0) : [body];
  if (!parts.length) return null;
  if (parts.length === 1) {
    return { lines: [formatTaggedLine(tags, 'PRIVMSG', target, parts[0]!)], semanticShape: 'single-message' };
  }

  if (multilineLimits) {
    const batches = planMultilineBatches(body, multilineLimits);
    return batches ? { lines: buildMultilineLines(target, batches, undefined, tags).lines, semanticShape: 'multiline-batch-group' } : null;
  }

  return {
    lines: parts.map((part) => formatTaggedLine(tags, 'PRIVMSG', target, part)),
    semanticShape: 'independent-message-lines',
  };
}
