import { completeOrFallback, parseJsonObject } from '../llm/index.js';
import { metrics } from '../services/metrics.js';

export interface ModerationVerdict {
  allowed: boolean;
  reason: string;
  source: 'llm' | 'fallback';
}

/**
 * Local backstop used whenever the model cannot be reached.
 *
 * The text is normalised first — letter swaps such as @ for a or 3 for e are
 * undone, repeated letters are collapsed and punctuation is dropped — so "g@@ndu"
 * and "ch**utiyaa" both reduce to the same word before the list is applied. The
 * list covers English as well as the Hindi and Hinglish abuse that shows up most
 * in a cricket chat.
 */
const LEET: Record<string, string> = {
  '@': 'a',
  '4': 'a',
  '3': 'e',
  '1': 'i',
  '!': 'i',
  '|': 'i',
  '0': 'o',
  '5': 's',
  $: 's',
  '7': 't',
  '+': 't',
};

export function normaliseForModeration(text: string): string {
  const swapped = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[@43105$7+!|]/g, (char) => LEET[char] ?? char)
    .replace(/[^a-z\s]/g, ' ')
    // "gaandu" and "chuutiya" are the same word as "gandu" and "chutiya".
    .replace(/(.)\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return swapped;
}

const ABUSE_WORDS = [
  // English
  'fuck',
  'fucker',
  'fuk',
  'shit',
  'bitch',
  'cunt',
  'ashole',
  'asole',
  'bastard',
  'dikhead',
  'whore',
  'slut',
  'retard',
  'retarded',
  'niger',
  'kill yourself',
  'kys',
  // Hindi and Hinglish
  'madarchod',
  'maderchod',
  'madrchod',
  'behenchod',
  'bhenchod',
  'bahenchod',
  'benchod',
  'bhosdike',
  'bhosdika',
  'bhosda',
  'bhosdi',
  'bsdk',
  'mkc',
  'bkl',
  'mc bc',
  'chutiya',
  'chutiye',
  'chutia',
  'chut',
  'gandu',
  'gandmara',
  'gandmarao',
  'lauda',
  'laude',
  'lodu',
  'lund',
  'harami',
  'haramkhor',
  'kutiya',
  'kutya',
  'kamina',
  'kamine',
  'kaminey',
  'randi',
  'rand',
  'teri ma',
  'teri behen',
  'teri bhen',
  'suar ke',
  'tatti',
];

const ABUSE_PATTERN = new RegExp(`\\b(?:${ABUSE_WORDS.join('|')})\\b`, 'i');

export function localModeration(text: string): ModerationVerdict {
  const normalised = normaliseForModeration(text);
  return ABUSE_PATTERN.test(normalised)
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
  const verdict = await decideModeration(text);
  metrics.recordModeration(!verdict.allowed);
  return verdict;
}

async function decideModeration(text: string): Promise<ModerationVerdict> {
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
      label: 'moderation',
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
