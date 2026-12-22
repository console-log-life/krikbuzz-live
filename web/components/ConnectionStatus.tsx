import type { ConnectionStatus as Status } from '@/lib/useMatchFeed';

const COPY: Record<Status, { label: string; dot: string }> = {
  connecting: { label: 'Connecting', dot: 'bg-amber-400' },
  live: { label: 'Live', dot: 'bg-pitch-500' },
  reconnecting: { label: 'Reconnecting', dot: 'bg-amber-400' },
  offline: { label: 'Offline', dot: 'bg-red-500' },
};

export function ConnectionStatus({ status, lastSeq }: { status: Status; lastSeq: number }) {
  const copy = COPY[status];
  return (
    <p
      className="flex min-w-[8.5rem] items-center justify-end gap-2 text-xs text-pitch-100"
      role="status"
      aria-live="polite"
    >
      <span
        className={`inline-block h-2 w-2 rounded-full ${copy.dot} ${status === 'live' ? 'animate-pulse' : ''}`}
        aria-hidden="true"
      />
      <span>{copy.label}</span>
      <span className="tabular-nums text-white/60">ball #{lastSeq}</span>
    </p>
  );
}
