import type { BallPayload } from '../models/ball.js';

/**
 * Exactly what the model is allowed to know about a ball.
 *
 * Its own delivery and the score after it, nothing else: no history, no career
 * figures, no other match. The same object is handed to the number guardrail
 * afterwards, so a line can only contain numbers that are in here.
 *
 * Kept in its own module because both the single-ball path and the batch need
 * it, and the batch is what stores the line they produce.
 */
export function ballFacts(ball: BallPayload): Record<string, unknown> {
  return {
    over: `${ball.over}.${ball.ballInOver}`,
    bowler: ball.bowler,
    batter: ball.batter,
    runsOffBat: ball.runsBat,
    extras: ball.extras,
    wicket: ball.wicket,
    legalDelivery: ball.isLegal,
    scoreAfterBall: ball.score,
    battingTeam: ball.battingTeam,
  };
}

/** A ball worth a line even on a metered connection: a wicket or a boundary. */
export function isNotable(ball: BallPayload): boolean {
  return Boolean(ball.wicket) || ball.runsBat === 4 || ball.runsBat === 6;
}
