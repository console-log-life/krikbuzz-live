import type { BallPayload } from '../models/ball.js';

/** The languages a fan can ask for. `en` is the default and the stored history. */
export const LANGUAGES = ['en', 'hi', 'hinglish'] as const;
export type Lang = (typeof LANGUAGES)[number];

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

export const LANGUAGE_LABELS: Record<Lang, string> = {
  en: 'English',
  hi: 'हिन्दी',
  hinglish: 'Hinglish',
};

/**
 * Hand-written fallbacks, one per outcome per language.
 *
 * These are what a fan actually sees whenever the model is slow, unreachable or
 * not configured at all, so each one has to read like real commentary on its own.
 * Player names are never transliterated: they are printed exactly as they appear
 * on the scorecard, in every language.
 */

const WICKET_HI: Record<string, string> = {
  bowled: 'बोल्ड',
  caught: 'कैच आउट',
  lbw: 'एलबीडब्ल्यू',
  'run-out': 'रन आउट',
  stumped: 'स्टंप आउट',
  'hit-wicket': 'हिट विकेट',
  'caught-and-bowled': 'कैच एंड बोल्ड',
};

const WICKET_HINGLISH: Record<string, string> = {
  bowled: 'bold',
  caught: 'catch out',
  lbw: 'LBW',
  'run-out': 'run out',
  stumped: 'stump out',
  'hit-wicket': 'hit wicket',
  'caught-and-bowled': 'catch and bold',
};

/** English, unchanged: this is the wording the feed has always used. */
function englishLine(ball: BallPayload): string {
  const over = `${ball.over}.${ball.ballInOver}`;
  const head = `${over} ${ball.bowler} to ${ball.batter},`;
  const score = `${ball.score.runs}/${ball.score.wickets} after ${ball.score.overs}`;

  if (ball.wicket) {
    return `${head} OUT! ${ball.wicket.playerOut} ${ball.wicket.kind.replace(/-/g, ' ')}. ${score}.`;
  }
  if (ball.extras.type === 'wide') {
    return `${head} wide, ${ball.extras.runs} to the total. ${score}.`;
  }
  if (ball.extras.type === 'no-ball') {
    const off = ball.runsBat > 0 ? ` and ${ball.runsBat} off the bat` : '';
    return `${head} no-ball${off}. ${score}.`;
  }
  if (ball.extras.type === 'bye' || ball.extras.type === 'leg-bye') {
    return `${head} ${ball.extras.runs} ${ball.extras.type}${ball.extras.runs > 1 ? 's' : ''}. ${score}.`;
  }
  if (ball.runsBat === 6) return `${head} SIX! That is out of the ground. ${score}.`;
  if (ball.runsBat === 4) return `${head} FOUR, beautifully timed. ${score}.`;
  if (ball.runsBat === 0) return `${head} no run. ${score}.`;
  return `${head} ${ball.runsBat} run${ball.runsBat > 1 ? 's' : ''}. ${score}.`;
}

/** Hindi, in Devanagari. */
function hindiLine(ball: BallPayload): string {
  const over = `${ball.over}.${ball.ballInOver}`;
  const head = `${over} ${ball.bowler} की गेंद ${ball.batter} को,`;
  const score = `स्कोर ${ball.score.runs}/${ball.score.wickets}, ${ball.score.overs} ओवर`;

  if (ball.wicket) {
    const kind = WICKET_HI[ball.wicket.kind] ?? 'आउट';
    return `${head} आउट! ${ball.wicket.playerOut} ${kind}। ${score}।`;
  }
  if (ball.extras.type === 'wide') {
    return `${head} वाइड, ${ball.extras.runs} रन अतिरिक्त। ${score}।`;
  }
  if (ball.extras.type === 'no-ball') {
    const off = ball.runsBat > 0 ? ` और बल्ले से ${ball.runsBat} रन` : '';
    return `${head} नो बॉल${off}। ${score}।`;
  }
  if (ball.extras.type === 'bye') {
    return `${head} ${ball.extras.runs} बाई। ${score}।`;
  }
  if (ball.extras.type === 'leg-bye') {
    return `${head} ${ball.extras.runs} लेग बाई। ${score}।`;
  }
  if (ball.runsBat === 6) return `${head} छक्का! गेंद मैदान के बाहर। ${score}।`;
  if (ball.runsBat === 4) return `${head} चौका! शानदार टाइमिंग। ${score}।`;
  if (ball.runsBat === 0) return `${head} कोई रन नहीं। ${score}।`;
  return `${head} ${ball.runsBat} रन। ${score}।`;
}

/** Hinglish: Hindi in Roman script, the way a fan would type it. */
function hinglishLine(ball: BallPayload): string {
  const over = `${ball.over}.${ball.ballInOver}`;
  const head = `${over} ${ball.bowler} to ${ball.batter},`;
  const score = `Score ${ball.score.runs}/${ball.score.wickets}, ${ball.score.overs} over`;

  if (ball.wicket) {
    const kind = WICKET_HINGLISH[ball.wicket.kind] ?? 'out';
    return `${head} OUT! ${ball.wicket.playerOut} ${kind} ho gaye. ${score}.`;
  }
  if (ball.extras.type === 'wide') {
    return `${head} wide ball, ${ball.extras.runs} extra run. ${score}.`;
  }
  if (ball.extras.type === 'no-ball') {
    const off = ball.runsBat > 0 ? ` aur bat se ${ball.runsBat} run` : '';
    return `${head} no ball${off}. ${score}.`;
  }
  if (ball.extras.type === 'bye') {
    return `${head} ${ball.extras.runs} bye. ${score}.`;
  }
  if (ball.extras.type === 'leg-bye') {
    return `${head} ${ball.extras.runs} leg bye. ${score}.`;
  }
  if (ball.runsBat === 6) return `${head} Chhakka! Seedha maidan ke bahar. ${score}.`;
  if (ball.runsBat === 4) return `${head} Chauka! Shaandaar timing. ${score}.`;
  if (ball.runsBat === 0) return `${head} koi run nahi. ${score}.`;
  return `${head} ${ball.runsBat} run. ${score}.`;
}

const BUILDERS: Record<Lang, (ball: BallPayload) => string> = {
  en: englishLine,
  hi: hindiLine,
  hinglish: hinglishLine,
};

/** The template line for a ball, in one language. */
export function templateLineFor(ball: BallPayload, lang: Lang = 'en'): string {
  return (BUILDERS[lang] ?? englishLine)(ball);
}

/** What the model is told to write in, per language. */
export const LANGUAGE_INSTRUCTIONS: Record<Lang, string> = {
  en: 'Write in English.',
  hi: 'Write in Hindi, in the Devanagari script. Keep player names in Latin script exactly as given.',
  hinglish:
    'Write in Hinglish: conversational Hindi written in Latin script, the way an Indian cricket fan types. Keep player names exactly as given.',
};
