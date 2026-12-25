'use client';

import { use } from 'react';
import Link from 'next/link';
import { useMatchFeed } from '@/lib/useMatchFeed';
import { usePreference } from '@/lib/usePreference';
import { useIdle } from '@/lib/useIdle';
import { useAuth } from '@/lib/auth';
import { LANGUAGES, type DataMode, type Lang } from '@/lib/types';
import { Scoreboard } from '@/components/Scoreboard';
import { BallFeed } from '@/components/BallFeed';
import { PredictionCard } from '@/components/PredictionCard';
import { Leaderboard } from '@/components/Leaderboard';
import { ChatPanel } from '@/components/ChatPanel';
import { AskBox } from '@/components/AskBox';
import { AdminControls } from '@/components/AdminControls';
import { ConnectionStatus } from '@/components/ConnectionStatus';
import { WinProbability } from '@/components/WinProbability';
import { TurningPoints } from '@/components/TurningPoints';
import { CatchupCard } from '@/components/CatchupCard';
import { InstallAndAlerts } from '@/components/InstallAndAlerts';
import { FeedSettings } from '@/components/FeedSettings';
import { CrowdPulse } from '@/components/CrowdPulse';
import { MatchLeagues } from '@/components/MatchLeagues';

const MODES: DataMode[] = ['full', 'lite'];

export default function MatchCentrePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [lang, setLang, langReady] = usePreference<Lang>('lang', 'en', LANGUAGES);
  const [mode, setMode, modeReady] = usePreference<DataMode>('mode', 'full', MODES);
  const sideReady = useIdle();
  const { token } = useAuth();
  const feed = useMatchFeed(id, { lang, mode, token });

  // The worm follows the side that batted first, so both names are needed.
  const firstBattingTeam =
    feed.winSeries.find((point) => point.innings === 1)?.battingTeam ??
    (feed.state?.match.currentInnings === 1 ? (feed.state?.match.battingTeam ?? null) : null);
  const secondBattingTeam =
    feed.winSeries.find((point) => point.innings === 2)?.battingTeam ??
    (feed.state?.match.currentInnings === 2
      ? (feed.state?.match.battingTeam ?? null)
      : (feed.state?.match.bowlingTeam ?? null));

  if (feed.error && !feed.state) {
    return (
      <div className="card" role="alert">
        <h1 className="mb-1 font-semibold">This match could not be loaded</h1>
        <p className="text-sm text-red-400">{feed.error}</p>
        <div className="mt-3 flex gap-2">
          <button type="button" className="btn-primary" onClick={feed.reload}>
            Try again
          </button>
          <Link href="/" className="btn-ghost">
            All matches
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <nav aria-label="Breadcrumb">
          <Link href="/" className="text-sm text-pitch-100 underline">
            All matches
          </Link>
        </nav>
        <ConnectionStatus status={feed.status} lastSeq={feed.lastSeq} />
      </div>

      <InstallAndAlerts lastBall={feed.balls[feed.balls.length - 1]} matchId={id} />

      <Scoreboard state={feed.state} />

      <WinProbability
        series={feed.winSeries}
        current={feed.winCurrent}
        firstBattingTeam={firstBattingTeam}
        secondBattingTeam={secondBattingTeam}
        loading={feed.loading}
        error={feed.error}
      />

      <FeedSettings
        lang={lang}
        onLangChange={setLang}
        mode={mode}
        onModeChange={setMode}
        usage={feed.dataUsage}
        ready={langReady && modeReady}
        reconnecting={feed.status !== 'live'}
      />

      {feed.inningsSummary && (
        <section className="card" aria-label="Innings summary">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-white/60">
            Innings {feed.inningsSummary.innings} summary
          </h2>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {feed.inningsSummary.highlights.map((highlight) => (
              <li key={highlight}>{highlight}</li>
            ))}
          </ul>
        </section>
      )}

      <AdminControls matchId={id} />

      <div className="grid gap-4 lg:grid-cols-[3fr,2fr]">
        <div className="space-y-4">
          <PredictionCard
            matchId={id}
            balls={feed.balls}
            innings={feed.state?.match.currentInnings ?? 1}
          />
          <CrowdPulse
            matchId={id}
            pulse={feed.pulse}
            latestBall={feed.balls[feed.balls.length - 1]}
            loading={feed.loading}
            onLocalPulse={feed.applyPulse}
          />
          <CatchupCard
            recap={feed.recap}
            onDismiss={feed.dismissRecap}
            onJumpToLatest={() => {
              const latest = feed.balls[feed.balls.length - 1];
              if (!latest) return;
              document
                .getElementById(`ball-${latest.seq}`)
                ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }}
          />
          <BallFeed
            balls={feed.balls}
            commentary={feed.commentary}
            loading={feed.loading}
            lang={lang}
            commentaryLoading={feed.commentaryLoading}
            reactions={feed.reactions}
          />
        </div>

        {/* The rooms around the match wait for the first quiet moment, so the
            score and the feed are usable while they mount. */}
        <div className="space-y-4">
          {sideReady ? (
            <>
              <TurningPoints
                points={feed.turningPoints}
                loading={feed.loading}
                error={feed.turningPointsError}
                onRefresh={feed.refreshTurningPoints}
              />
              <Leaderboard rows={feed.leaderboard} loading={feed.loading} />
              <MatchLeagues matchId={id} boards={feed.leagueBoards} />
              <AskBox matchId={id} lang={lang} />
              <ChatPanel matchId={id} messages={feed.chat} loading={feed.loading} />
            </>
          ) : (
            <div className="card" aria-busy="true" aria-label="Side panels loading">
              <div className="skeleton h-5 w-32" />
              <div className="skeleton mt-3 h-4 w-full" />
              <div className="skeleton mt-2 h-4 w-3/4" />
            </div>
          )}
        </div>
      </div>

      {feed.overEnd && (
        <p className="text-center text-xs text-white/60" role="status">
          Over {feed.overEnd.over + 1} went for {feed.overEnd.runsInOver} runs ({feed.overEnd.bucket}).
        </p>
      )}
    </div>
  );
}
