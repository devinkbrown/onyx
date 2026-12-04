/** Private reporting keeps notes out of application state and storage. An
 * unresolved send retains only a fingerprint and its id in this browser tab. */
import { parseIRCMessage } from '@/lib/irc/parser';
import type { OwnerSnapshot, PrivateIngressEvent, SendAdmission } from './contracts';

type Status = 'loading' | 'ready' | 'sending' | 'stored' | 'unavailable' | 'invalid' | 'rejected' | 'unknown' | 'retry-mismatch';
export interface PrivateReportState {
  readonly flow: string;
  readonly status: Status;
  readonly recipient: string | null;
  readonly receipt: string | null;
}
interface Retry {
  readonly id: string;
  readonly salt: string;
  readonly digest: string;
}
interface Request {
  readonly owner: OwnerSnapshot;
  readonly flow: string;
  readonly prefix: string;
  readonly recipient: string | null;
  readonly retryKey: string | null;
  readonly retry: Retry | null;
  timer: ReturnType<typeof setTimeout> | null;
}
interface Dependencies {
  isCurrent(owner: OwnerSnapshot): boolean;
  currentEndpoint(): string;
  currentServer(): string | null;
  currentNick(): string | null;
  available(): boolean;
  mint(): string;
  send(owner: OwnerSnapshot, line: string): SendAdmission;
  emit(owner: OwnerSnapshot, state: PrivateReportState): void;
}

const HEX_ID = /^[a-f0-9]{32}$/u;
const REASONS = new Set(['harassment', 'spam', 'impersonation', 'other']);
const TOKEN = /^[^:\s,\u0000-\u001f\u007f]+$/u;
const CONTROLS = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/u;
const encoder = new TextEncoder();
const byteLength = (value: string) => encoder.encode(value).byteLength;
const MAX_UNSETTLED = 8;

async function fingerprint(salt: string, note: string): Promise<string> {
  const bytes = encoder.encode(salt + note);
  try {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  } finally {
    bytes.fill(0);
  }
}

export function createPrivateReport(deps: Dependencies) {
  let pending: Request | null = null;
  let ready: { owner: OwnerSnapshot; flow: string; recipient: string } | null = null;
  let preparing: symbol | null = null;
  const retries = new Map<string, Retry>();

  const emit = (owner: OwnerSnapshot, flow: string, status: Status, recipient: string | null = null, receipt: string | null = null) => {
    if (deps.isCurrent(owner)) deps.emit(owner, { flow, status, recipient, receipt });
  };
  const clear = () => {
    if (pending?.timer) clearTimeout(pending.timer);
    pending = null;
  };
  const start = (request: Request, line: string) => {
    pending = request;
    request.timer = setTimeout(() => {
      if (pending !== request) return;
      clear();
      emit(request.owner, request.flow, request.retry ? 'unknown' : 'unavailable', request.recipient);
    }, 15_000);
    const result = deps.send(request.owner, line);
    if (pending === request && result.kind === 'blocked') {
      clear();
      emit(request.owner, request.flow, 'unavailable', request.recipient);
    }
    return result.kind !== 'blocked';
  };
  return {
    info(owner: OwnerSnapshot, flow: string) {
      if (!deps.isCurrent(owner)) return;
      if (pending && !deps.isCurrent(pending.owner)) clear();
      if (pending || preparing) { emit(owner, flow, 'unavailable'); return; }
      ready = null;
      const prefix = deps.currentServer();
      if (!prefix || !deps.available()) { emit(owner, flow, 'unavailable'); return; }
      emit(owner, flow, 'loading');
      start({ owner, flow, prefix, retry: null, retryKey: null, recipient: null, timer: null }, 'REPORT INFO');
    },
    async submit(owner: OwnerSnapshot, flow: string, target: string, reason: string, note: string): Promise<boolean> {
      if (!deps.isCurrent(owner)) return false;
      if (pending && !deps.isCurrent(pending.owner)) clear();
      if (pending || preparing) return false;
      const prefix = deps.currentServer();
      const current = ready;
      if (!prefix || !deps.available() || !owner.accountId || !current || current.flow !== flow || !deps.isCurrent(current.owner)) {
        emit(owner, flow, 'unavailable');
        return false;
      }
      const recipient = current.recipient;
      if (target.length > 64 || !TOKEN.test(target) || byteLength(target) > 64 || !REASONS.has(reason)
        || note.length > 240 || byteLength(note) > 240 || CONTROLS.test(note)) {
        emit(owner, flow, 'invalid', recipient);
        return false;
      }
      const key = JSON.stringify([owner.networkId, owner.accountId, deps.currentEndpoint(), prefix, recipient, target, reason]);
      const previous = retries.get(key);
      if (!previous && retries.size >= MAX_UNSETTLED) {
        emit(owner, flow, 'unavailable', recipient);
        return false;
      }
      const id = previous?.id ?? deps.mint();
      const salt = previous?.salt ?? deps.mint();
      if (!HEX_ID.test(id) || !HEX_ID.test(salt)) { emit(owner, flow, 'unavailable', recipient); return false; }

      const preparation = Symbol();
      preparing = preparation;
      emit(owner, flow, 'sending', recipient);
      let digest: string;
      try {
        digest = await fingerprint(salt, note);
      } catch {
        if (preparing === preparation) {
          preparing = null;
          emit(owner, flow, 'unavailable', recipient);
        }
        return false;
      }
      if (preparing !== preparation) return false;
      preparing = null;
      if (!deps.isCurrent(owner) || deps.currentServer() !== prefix || ready !== current || !deps.available()) return false;
      if (previous && previous.digest !== digest) {
        emit(owner, flow, 'retry-mismatch', recipient);
        return false;
      }
      const retry = { id, salt, digest };
      retries.set(key, retry);
      ready = null;
      const sent = start({ owner, flow, prefix, retry, retryKey: key, recipient, timer: null }, `REPORT SUBMIT ${id} ${target} ${reason} :${note}`);
      if (!sent && !previous && retries.get(key) === retry) retries.delete(key);
      return sent;
    },
    consume(event: PrivateIngressEvent): boolean {
      const parsed = event.parsed ?? parseIRCMessage(event.line);
      const body = parsed.params[1];
      const trusted = event.sourceKind === 'server' && parsed.prefix === deps.currentServer()
        && parsed.command === 'NOTICE' && parsed.params[0] === deps.currentNick();
      const prefixlessFailure = event.sourceKind === 'prefixless-protocol' && parsed.command === 'FAIL' && parsed.params[0] === 'REPORT';
      if (!(trusted && !!body && /^(?:REPORT |FAIL REPORT )/u.test(body)) && !prefixlessFailure) return false;
      const request = pending;
      if (!request || !deps.isCurrent(event.owner) || !deps.isCurrent(request.owner) || deps.currentServer() !== request.prefix) return true;
      if (prefixlessFailure || body?.startsWith('FAIL REPORT ')) {
        const code = prefixlessFailure ? parsed.params[1] : /^FAIL REPORT ([A-Z_]+):/u.exec(body ?? '')?.[1];
        clear();
        const uncertain = code === 'UNAVAILABLE';
        if (request.retryKey && !uncertain) retries.delete(request.retryKey);
        emit(request.owner, request.flow, request.retry ? (uncertain ? 'unknown' : 'rejected') : 'unavailable', request.recipient);
        return true;
      }
      if (!request.retry && body?.startsWith('REPORT INFO ')) {
        const recipient = body.slice('REPORT INFO '.length).trim();
        clear();
        if (!recipient || byteLength(recipient) > 128 || CONTROLS.test(recipient)) {
          emit(request.owner, request.flow, 'unavailable');
        } else {
          ready = { owner: request.owner, flow: request.flow, recipient };
          emit(request.owner, request.flow, 'ready', recipient);
        }
      } else if (request.retry && body?.startsWith('REPORT STORED ')) {
        const [, , id, receipt, extra] = body.split(' ');
        if (id === request.retry.id && receipt && HEX_ID.test(receipt) && extra === undefined) {
          clear();
          if (request.retryKey) retries.delete(request.retryKey);
          emit(request.owner, request.flow, 'stored', request.recipient, receipt);
        }
      }
      return true;
    },
    retire() {
      clear();
      preparing = null;
      ready = null;
    },
    dispose() {
      this.retire();
      retries.clear();
    },
  };
}
