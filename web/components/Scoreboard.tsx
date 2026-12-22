import type { MatchState } from '@/lib/types';

export function Scoreboard({ state }: { state: MatchState | null }) {
  if (!state) {
    return (
      // The skeleton mirrors the real card line for line: a short one would let
      // everything below it jump down the moment the first state arrives.
      <section className="card" aria-busy="true" aria-label="Scoreboard loading">
        <div className="flex items-baseline justify-between gap-2">
          <div className="space-y-2">
            <div className="skeleton h-4 w-32" />
            <div className="skeleton h-9 w-24" />
          </div>
          <div className="flex gap-5">
            {['overs', 'rate', 'innings'].map((key) => (
              <div key={key} className="space-y-1">
                <div className="skeleton h-3 w-12" />
                <div className="skeleton h-4 w-10" />
              </div>
            ))}
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <div className="skeleton h-3 w-16" />
            <div className="skeleton h-4 w-40" />
            <div className="skeleton h-4 w-36" />
          </div>
          <div className="space-y-2">
            <div className="skeleton h-3 w-16" />
            <div className="skeleton h-4 w-40" />
          </div>
        </div>
      </section>
    );
  }

  const { match, score, batters, bowlers, striker } = state;
  const bowler = bowlers.find((line) => line.name === state.bowler) ?? bowlers[0];
  const chase =
    match.currentInnings === 2 && match.target
      ? Math.max(0, match.target - score.runs)
      : null;

  return (
    <section className="card" aria-label="Scoreboard">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-sm font-medium text-pitch-100">{match.battingTeam}</h1>
          <p className="text-3xl font-bold tabular-nums">
            {score.runs}
            <span className="text-white/50">/</span>
            {score.wickets}
          </p>
        </div>
        <dl className="flex gap-5 text-right text-sm">
          <div>
            <dt className="text-white/50">Overs</dt>
            <dd className="tabular-nums font-semibold">{score.overs}</dd>
          </div>
          <div>
            <dt className="text-white/50">Run rate</dt>
            <dd className="tabular-nums font-semibold">{score.runRate.toFixed(2)}</dd>
          </div>
          <div>
            <dt className="text-white/50">Innings</dt>
            <dd className="font-semibold">{match.currentInnings}</dd>
          </div>
        </dl>
      </div>

      {chase !== null && (
        <p className="mt-2 rounded-lg bg-pitch-700/40 px-3 py-2 text-sm">
          {match.battingTeam} need <strong className="tabular-nums">{chase}</strong> more to win,
          target <span className="tabular-nums">{match.target}</span>.
        </p>
      )}

      {match.result && (
        <p className="mt-2 rounded-lg bg-white/10 px-3 py-2 text-sm font-medium">{match.result}</p>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <h2 className="mb-1 text-xs uppercase tracking-wide text-white/50">Batting</h2>
          {batters.length === 0 ? (
            <p className="text-sm text-white/50">No batter has faced a ball yet.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {batters.map((batter) => (
                <li key={batter.name} className="flex justify-between gap-2">
                  <span>
                    {batter.name}
                    {batter.name === striker && (
                      <span className="text-pitch-300" aria-label="on strike">
                        {' '}
                        *
                      </span>
                    )}
                  </span>
                  <span className="tabular-nums text-white/70">
                    {batter.runs} ({batter.balls})
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h2 className="mb-1 text-xs uppercase tracking-wide text-white/50">Bowling</h2>
          {!bowler ? (
            <p className="text-sm text-white/50">No bowler has started yet.</p>
          ) : (
            <p className="flex justify-between gap-2 text-sm">
              <span>{bowler.name}</span>
              <span className="tabular-nums text-white/70">
                {bowler.wickets}/{bowler.runsConceded} ({bowler.overs})
              </span>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
