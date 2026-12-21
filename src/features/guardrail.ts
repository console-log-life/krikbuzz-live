/**
 * Number guardrail for generated answers.
 *
 * Everything the model is allowed to state comes from a tool's output. After the
 * answer is written, every number in it is checked against the numbers that tool
 * returned; one that is not there means the model invented it, and the answer is
 * thrown away in favour of the template.
 */

const NUMBER_PATTERN = /-?\d+(?:\.\d+)?/g;

/**
 * Devanagari digits map onto the same values as ASCII ones, so a Hindi line is
 * checked by exactly the same rule as an English one.
 */
export function normaliseDigits(text: string): string {
  return text.replace(/[\u0966-\u096f]/g, (char) => String(char.charCodeAt(0) - 0x0966));
}

/** Every number in a value, including numbers inside strings such as "12.3". */
export function collectNumbers(value: unknown, into: Set<number> = new Set()): Set<number> {
  if (typeof value === 'number') {
    if (Number.isFinite(value)) into.add(value);
    return into;
  }
  if (typeof value === 'string') {
    const text = normaliseDigits(value);
    for (const token of text.match(NUMBER_PATTERN) ?? []) {
      const parsed = Number(token);
      if (Number.isFinite(parsed)) into.add(parsed);
    }
    // "12.3" overs also means 12 overs and 3 balls, both of which an answer may cite.
    for (const part of text.split(/[^0-9]+/)) {
      if (part === '') continue;
      const parsed = Number(part);
      if (Number.isFinite(parsed)) into.add(parsed);
    }
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, into);
    return into;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectNumbers(item, into);
    return into;
  }
  return into;
}

export function extractNumbers(text: string): number[] {
  return (normaliseDigits(text).match(NUMBER_PATTERN) ?? [])
    .map((token) => Number(token))
    .filter((value) => Number.isFinite(value));
}

export interface GuardrailResult {
  ok: boolean;
  /** Numbers in the answer that the tool output does not support. */
  unsupported: number[];
}

/**
 * Passes only when every number in the answer appears in the tool output.
 * Compared with a small tolerance so 8.5 and 8.50 are the same number.
 */
export function checkNumbers(answer: string, toolData: unknown): GuardrailResult {
  const allowed = collectNumbers(toolData);
  const unsupported = extractNumbers(answer).filter(
    (value) => ![...allowed].some((candidate) => Math.abs(candidate - value) < 1e-6),
  );
  return { ok: unsupported.length === 0, unsupported };
}
