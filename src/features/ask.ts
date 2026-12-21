import { completeOrFallback, parseJsonObject } from '../llm/index.js';
import { logger } from '../util/logger.js';
import { loadMatchStats } from '../services/statsService.js';
import { findTool, toolCatalogue, type ToolResult } from './askTools.js';
import { checkNumbers } from './guardrail.js';

export const REFUSAL =
  "I can only answer from this match's data, and it doesn't cover that.";

export interface AskResult {
  answer: string;
  /** Which tool supplied the facts, or null when the question was refused. */
  tool: string | null;
  /** 'llm' when the model wrote it, 'template' when it was built from the data. */
  source: 'llm' | 'template' | 'refusal';
  /** Set when the model's wording was rejected by the number check. */
  guardrail?: { rejected: true; unsupported: number[] };
}

const SELECT_PROMPT = [
  'You route questions about a live cricket match to exactly one data tool.',
  'You have no knowledge of cricket outside the tools. If no tool can answer the',
  'question — predictions, opinions, player history, other matches, rules, anything',
  'not in the list — choose null.',
  'Reply with JSON only: {"tool": "<tool name or null>", "args": {}}',
].join(' ');

const ANSWER_PROMPT = [
  'You answer a cricket question for a live match centre.',
  'Use ONLY the JSON data provided. Every number you write must appear in that JSON.',
  'Do not add context, history, opinions or predictions. One or two short sentences.',
  'Plain text, no markdown, no quotes.',
].join(' ');

interface Selection {
  tool: string | null;
  args: Record<string, unknown>;
}

/** Keyword routing used whenever the model is unavailable. */
export function selectToolLocally(question: string): Selection {
  const q = question.toLowerCase();
  if (/\b(score|scorecard|how are|standing|runs so far)\b/.test(q)) return { tool: 'current_score', args: {} };
  if (/\b(top scorer|highest scorer|most runs|leading run)/.test(q)) return { tool: 'top_scorers', args: {} };
  if (/\b(most wickets|top wicket|leading wicket|best bowler)/.test(q)) return { tool: 'top_wicket_takers', args: {} };
  if (/\b(required|need to win|chase|rrr|run rate needed)/.test(q)) return { tool: 'required_run_rate', args: {} };
  if (/\b(four|six|boundar)/.test(q)) return { tool: 'boundaries_count', args: {} };
  if (/\b(extra|wide|no.?ball|bye)/.test(q)) return { tool: 'extras_breakdown', args: {} };
  if (/\b(last|recent|previous) (\d+ )?(ball|delivery|deliveries)/.test(q)) return { tool: 'last_balls', args: {} };
  if (/\bpartnership\b/.test(q)) return { tool: 'partnership', args: {} };
  if (/\bover \d+/.test(q)) {
    const over = Number(/over (\d+)/.exec(q)?.[1] ?? '0');
    return { tool: 'over_runs', args: { over } };
  }
  if (/\b(venue|teams|format|which match|target)\b/.test(q)) return { tool: 'match_info', args: {} };
  return { tool: null, args: {} };
}

async function chooseTool(question: string): Promise<Selection> {
  const outcome = await completeOrFallback<Selection>(
    {
      messages: [
        { role: 'system', content: `${SELECT_PROMPT}\n\nTools:\n${toolCatalogue()}` },
        { role: 'user', content: question },
      ],
      json: true,
      temperature: 0,
      maxTokens: 120,
      label: 'ask_tool',
    },
    (raw) => {
      const parsed = parseJsonObject<{ tool?: unknown; args?: unknown }>(raw);
      const tool = typeof parsed.tool === 'string' && parsed.tool !== 'null' ? parsed.tool : null;
      const args =
        parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args)
          ? (parsed.args as Record<string, unknown>)
          : {};
      return { tool, args };
    },
    () => selectToolLocally(question),
  );
  return outcome.value;
}

async function writeAnswer(question: string, tool: ToolResult): Promise<AskResult> {
  const outcome = await completeOrFallback<string>(
    {
      messages: [
        { role: 'system', content: ANSWER_PROMPT },
        {
          role: 'user',
          content: `Question: ${question}\n\nData: ${JSON.stringify(tool.data)}`,
        },
      ],
      temperature: 0.2,
      maxTokens: 160,
      label: 'ask_answer',
    },
    (text) => {
      const line = text.trim().replace(/^["']|["']$/g, '');
      if (line.length < 3) throw new Error('answer too short');
      return line;
    },
    () => tool.template,
  );

  if (outcome.source !== 'llm') {
    return { answer: tool.template, tool: null, source: 'template' };
  }

  // The guardrail: an answer citing a number the tool never returned is discarded.
  const check = checkNumbers(outcome.value, tool.data);
  if (!check.ok) {
    logger.warn('ask guardrail rejected an answer', { unsupported: check.unsupported });
    return {
      answer: tool.template,
      tool: null,
      source: 'template',
      guardrail: { rejected: true, unsupported: check.unsupported },
    };
  }

  return { answer: outcome.value, tool: null, source: 'llm' };
}

/**
 * Answers a question about one match, grounded in stored data.
 *
 * The model only ever picks a tool and phrases the result: it cannot query the
 * database, and anything no tool covers is refused rather than guessed.
 */
export async function askMatch(matchId: string, question: string): Promise<AskResult> {
  const selection = await chooseTool(question);
  if (!selection.tool) {
    return { answer: REFUSAL, tool: null, source: 'refusal' };
  }

  const tool = findTool(selection.tool);
  if (!tool) {
    return { answer: REFUSAL, tool: null, source: 'refusal' };
  }

  const stats = await loadMatchStats(matchId);
  const result = tool.run(stats, selection.args);
  const answered = await writeAnswer(question, result);
  return { ...answered, tool: tool.name };
}
