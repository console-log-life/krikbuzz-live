import { describe, expect, it } from 'vitest';
import { checkNumbers, collectNumbers, extractNumbers } from '../src/features/guardrail.js';
import { selectToolLocally, REFUSAL } from '../src/features/ask.js';

describe('collectNumbers', () => {
  it('finds numbers nested anywhere in the tool output', () => {
    const numbers = collectNumbers({
      runs: 142,
      batters: [{ name: 'R. Deshmukh', runs: 58, balls: 34 }],
      overs: '15.4',
    });
    expect(numbers.has(142)).toBe(true);
    expect(numbers.has(58)).toBe(true);
    expect(numbers.has(34)).toBe(true);
    // "15.4" is the over count and also means 15 overs and 4 balls.
    expect(numbers.has(15.4)).toBe(true);
    expect(numbers.has(15)).toBe(true);
    expect(numbers.has(4)).toBe(true);
  });

  it('extracts numbers from a sentence', () => {
    expect(extractNumbers('They are 142/3 after 15.4 overs')).toEqual([142, 3, 15.4]);
  });
});

describe('number guardrail', () => {
  const toolData = { runs: 142, wickets: 3, overs: '15.4', runRate: 9.06 };

  it('accepts an answer whose numbers all come from the tool output', () => {
    const result = checkNumbers('They are 142 for 3 after 15.4 overs at 9.06 an over.', toolData);
    expect(result.ok).toBe(true);
    expect(result.unsupported).toEqual([]);
  });

  it('rejects an answer containing an invented number', () => {
    const result = checkNumbers('They are 142 for 3, chasing 199 with 7 sixes.', toolData);
    expect(result.ok).toBe(false);
    expect(result.unsupported).toContain(199);
    expect(result.unsupported).toContain(7);
  });

  it('rejects a plausible but unsupported statistic', () => {
    // 58 never appears in the tool output, so it cannot be stated.
    expect(checkNumbers('R. Deshmukh is on 58.', toolData).ok).toBe(false);
  });

  it('treats 9.06 and 9.060 as the same number', () => {
    expect(checkNumbers('The run rate is 9.060.', toolData).ok).toBe(true);
  });

  it('accepts an answer with no numbers at all', () => {
    expect(checkNumbers('The chase has not started yet.', toolData).ok).toBe(true);
  });
});

describe('local tool routing', () => {
  it('routes common questions to a tool', () => {
    expect(selectToolLocally('What is the score?').tool).toBe('current_score');
    expect(selectToolLocally('Who is the top scorer right now?').tool).toBe('top_scorers');
    expect(selectToolLocally('Who has the most wickets?').tool).toBe('top_wicket_takers');
    expect(selectToolLocally('What is the required run rate?').tool).toBe('required_run_rate');
    expect(selectToolLocally('How many sixes have been hit?').tool).toBe('boundaries_count');
  });

  it('chooses no tool for questions the data cannot answer', () => {
    expect(selectToolLocally('Who will win this match?').tool).toBeNull();
    expect(selectToolLocally('How many Test centuries does he have?').tool).toBeNull();
    expect(REFUSAL).toMatch(/only answer from this match/i);
  });
});
