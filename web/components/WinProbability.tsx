'use client';

import { useMemo } from 'react';
import type { WinProbabilityPoint } from '@/lib/types';

interface Props {
  series: WinProbabilityPoint[];
  current: WinProbabilityPoint | null;
  /** The side that batted first; the worm tracks their chance throughout. */
  firstBattingTeam: string | null;
  secondBattingTeam: string | null;
  loading: boolean;
  error: string | null;
}

const VIEW_WIDTH = 320;
const VIEW_HEIGHT = 96;

/**
 * The worm follows one team all the way through, so the line never changes
 * meaning: the chance of the side that batted first. In the second innings that
 * is the bowling side, so the reading is flipped.
 */
function chanceOfFirstBattingSide(point: WinProbabilityPoint): number {
  return point.innings === 1 ? point.battingTeamPct : point.bowlingTeamPct;
}

export function WinProbability({
  series,
  current,
  firstBattingTeam,
  secondBattingTeam,
  loading,
  error,
}: Props) {
  const { path, inningsBreakX, summary } = useMemo(() => {
    if (series.length === 0) {
      return { path: '', inningsBreakX: null as number | null, summary: '' };
    }

    const step = series.length > 1 ? VIEW_WIDTH / (series.length - 1) : VIEW_WIDTH;
    const points = series.map((point, index) => {
      const x = series.length > 1 ? index * step : VIEW_WIDTH / 2;
      const y = VIEW_HEIGHT - (chanceOfFirstBattingSide(point) / 100) * VIEW_HEIGHT;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const breakIndex = series.findIndex((point) => point.innings === 2);
    const latest = series[series.length - 1];
    const opening = series[0];

    return {
      path: points.join(' '),
      inningsBreakX: breakIndex > 0 ? breakIndex * step : null,
      summary:
        latest && opening && firstBattingTeam
          ? `${firstBattingTeam} started this match at ${chanceOfFirstBattingSide(opening)} percent and are now at ${chanceOfFirstBattingSide(latest)} percent across ${series.length} deliveries.`
          : '',
    };
  }, [series, firstBattingTeam]);

  const battingPct = current?.battingTeamPct ?? 50;
  const bowlingPct = current?.bowlingTeamPct ?? 50;

  return (
    <section className="card" aria-label="Win probability">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-white/60">
          Win probability
        </h2>
        <p className="text-xs text-white/60">from the score, overs left and wickets in hand</p>
      </div>

      {/* One height for all four states, so the card below never jumps when the
          skeleton becomes a chart. */}
      <div className="min-h-[7.5rem]">
      {error ? (
        <p className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : loading ? (
        <div className="space-y-2" aria-busy="true">
          <div className="skeleton h-24 w-full" />
          <div className="skeleton h-4 w-40" />
        </div>
      ) : series.length === 0 ? (
        <p className="text-sm text-white/50">
          The worm starts once the first ball has been bowled.
        </p>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
            className="h-24 w-full"
            preserveAspectRatio="none"
            role="img"
            aria-label={summary}
          >
            {/* The even line: above it the side batting first is favoured. */}
            <line
              x1="0"
              y1={VIEW_HEIGHT / 2}
              x2={VIEW_WIDTH}
              y2={VIEW_HEIGHT / 2}
              stroke="rgba(255,255,255,0.18)"
              strokeDasharray="4 4"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
            {inningsBreakX !== null && (
              <line
                x1={inningsBreakX}
                y1="0"
                x2={inningsBreakX}
                y2={VIEW_HEIGHT}
                stroke="rgba(255,255,255,0.3)"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <polyline
              points={path}
              fill="none"
              stroke="#2f7d4f"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <p className="mt-1 text-xs text-white/60">
            Line: {firstBattingTeam ?? 'the side batting first'}
            {inningsBreakX !== null ? ' · the upright marks the innings break' : ''}
          </p>
        </>
      )}
      </div>

      <div className="mt-3 space-y-2">
        <ProbabilityBar
          label={current?.battingTeam ?? secondBattingTeam ?? 'Batting side'}
          pct={battingPct}
          tone="bg-pitch-500"
        />
        <ProbabilityBar
          label={
            current
              ? current.battingTeam === firstBattingTeam
                ? (secondBattingTeam ?? 'Bowling side')
                : (firstBattingTeam ?? 'Bowling side')
              : 'Bowling side'
          }
          pct={bowlingPct}
          tone="bg-white/30"
        />
      </div>

      {series.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-white/60">Readings as a table</summary>
          <table className="mt-2 w-full text-xs">
            <caption className="sr-only-live">
              Win probability after selected deliveries
            </caption>
            <thead>
              <tr className="text-left text-white/50">
                <th scope="col" className="py-1">
                  Over
                </th>
                <th scope="col" className="py-1">
                  Batting side
                </th>
                <th scope="col" className="py-1 text-right">
                  Chance
                </th>
              </tr>
            </thead>
            <tbody>
              {sampleSeries(series).map((point) => (
                <tr key={point.seq} className="border-t border-white/5">
                  <td className="py-1 tabular-nums">
                    {point.over}.{point.ballInOver}
                  </td>
                  <td className="py-1">{point.battingTeam}</td>
                  <td className="py-1 text-right tabular-nums">{point.battingTeamPct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

function ProbabilityBar({ label, pct, tone }: { label: string; pct: number; tone: string }) {
  return (
    <div>
      <div className="mb-0.5 flex justify-between text-xs">
        <span>{label}</span>
        <span className="tabular-nums font-semibold">{pct}%</span>
      </div>
      <div
        className="h-2 w-full overflow-hidden rounded-full bg-white/10"
        role="meter"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label} win chance`}
      >
        <div className={`h-full ${tone}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** At most a dozen rows, so the table fallback stays readable. */
function sampleSeries(series: WinProbabilityPoint[]): WinProbabilityPoint[] {
  if (series.length <= 12) return series;
  const stride = Math.ceil(series.length / 12);
  const sampled = series.filter((_, index) => index % stride === 0);
  const last = series[series.length - 1];
  if (last && sampled[sampled.length - 1]?.seq !== last.seq) sampled.push(last);
  return sampled;
}
