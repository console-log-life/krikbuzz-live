import type { LeaderboardRow } from '@/lib/types';

export function Leaderboard({ rows, loading }: { rows: LeaderboardRow[]; loading: boolean }) {
  return (
    <section className="card" aria-label="Prediction leaderboard">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
        Leaderboard
      </h2>

      {loading ? (
        <div className="space-y-2" aria-busy="true">
          {[0, 1, 2].map((key) => (
            <div key={key} className="skeleton h-6 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-white/50">
          Nobody has scored yet. Call an over and you will appear here.
        </p>
      ) : (
        <table className="w-full text-sm">
          <caption className="sr-only-live">Fans ranked by prediction points</caption>
          <thead>
            <tr className="text-left text-xs uppercase text-white/50">
              <th scope="col" className="py-1">
                #
              </th>
              <th scope="col" className="py-1">
                Fan
              </th>
              <th scope="col" className="py-1 text-right">
                Calls
              </th>
              <th scope="col" className="py-1 text-right">
                Points
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 10).map((row) => (
              <tr key={row.userId} className="border-t border-white/5">
                <td className="py-1 tabular-nums text-white/50">{row.rank}</td>
                <td className="py-1">{row.userName}</td>
                <td className="py-1 text-right tabular-nums text-white/60">{row.predictions}</td>
                <td className="py-1 text-right font-semibold tabular-nums">{row.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
