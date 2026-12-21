import { completeOrFallback, parseJsonObject } from '../llm/index.js';

export interface ModerationVerdict {
  allowed: boolean;
  reason: string;
  source: 'llm' | 'fallback';
}

/**
 * Local backstop used whenever the model cannot be reached. Covers English and
 * common Hindi/Hinglish abuse, including the usual letter swaps (@ for a, 3 for e).
 */
const BLOCKLIST: RegExp[] = [
  /\bf+u+c+k+/i,
  /\bsh[i1!]+t+\b/i,
  /\bb[i1!]tch\b/i,
  /\bc+u+n+t+\b/i,
  /\ba+s+s+h+o+l+e+/i,
  /\bd[i1!]ck head\b/i,
  /\bbastard\b/i,
  /\bwh[o0]re\b/i,
  /\bret[a@]rd/i,
  /\bn[i1!]gg[ae3]r/i,
  /\bm[a@]d[ae]rch[o0]d/i,
  /\bm[a@][a@]?dar\s?ch[o0]d/i,
  /\bbh[e3]n?\s?ch[o0]d/i,
  /\bbhsdk\b/i,
  /\bmc\s?bc\b/i,
  /\bb[e3]h[e3]n\s?k[e3]\b/i,
  /\bch[u0]t[i1!]y[a@]/i,
  /\bch[u0]ti+ya/i,
  /\bg[a@]nd[u0]+\b/i,
  /\bg[a@]ndm[a@]r/i,
  /\bl[a@]ud[e3]?\b/i,
  /\bl[o0]d[u0]\b/i,
  /\bh[a@]r[a@]m[i1!]\b/i,
  /\bkut[i1!]y[a@]\b/i,
  /\bk[a@]m[i1!]n[ae3]\b/i,
  /\brandi\b/i,
  /\bsuar\s?k[e3]\b/i,
  /\bteri\s?m[a@]+\b/i,
  /\bteri\s?behen\b/i,
  /\bk[i1!]ll\s+y[o0]urs[e3]lf\b/i,
];

export function localModeration(text: string): ModerationVerdict {
  const normalised = text.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const hit = BLOCKLIST.find((pattern) => pattern.test(normalised));
  return hit
    ? { allowed: false, reason: 'Message contains abusive language.', source: 'fallback' }
    : { allowed: true, reason: 'ok', source: 'fallback' };
}

const SYSTEM_PROMPT = [
  'You moderate a live cricket chat. Decide whether a message is abusive:',
  'slurs, harassment, threats or sexual abuse in any language, including Hindi',
  'and Hinglish written in Latin script. Banter, criticism of players and strong',
  'opinions are allowed. Reply with JSON only:',
  '{"allowed": true|false, "reason": "<short reason>"}',
].join(' ');

/**
 * Asks the model first and falls back to the local list. The local list also runs
 * ahead of the model, so obvious abuse is blocked even when the model would
 * allow it or is unreachable.
 */
export async function moderateChat(text: string): Promise<ModerationVerdict> {
  const local = localModeration(text);
  if (!local.allowed) return local;

  const outcome = await completeOrFallback<ModerationVerdict>(
    {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: text },
      ],
      json: true,
      temperature: 0,
      maxTokens: 80,
    },
    (raw) => {
      const parsed = parseJsonObject<{ allowed?: unknown; reason?: unknown }>(raw);
      if (typeof parsed.allowed !== 'boolean') throw new Error('moderation missing allowed flag');
      return {
        allowed: parsed.allowed,
        reason: typeof parsed.reason === 'string' ? parsed.reason : 'Flagged by moderation.',
        source: 'llm',
      };
    },
    () => local,
  );

  return outcome.value;
}
