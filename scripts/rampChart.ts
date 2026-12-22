/**
 * Draws the ramp results as an SVG, straight from the JSON the ramp wrote.
 *
 *   npx tsx scripts/rampChart.ts docs/ramp-before.json docs/ramp-after.json \
 *     --out docs/ramp.svg
 *
 * Hand-drawn charts go stale; this one is regenerated from the measurements,
 * so what the README shows is what the last run produced.
 */
import { readFile, writeFile } from 'node:fs/promises';

interface Row {
  clients: number;
  intervalMs: number;
  connected: number;
  p50: number;
  p95: number;
  p99: number;
  missed: number;
  server: { balls: { fanoutMs: { p95: number } } } | null;
}

interface RampFile {
  label: string;
  results: Row[];
  speedResults?: Row[];
}

const WIDTH = 760;
const HEIGHT = 420;
const PADDING = { top: 48, right: 150, bottom: 56, left: 64 };
const PLOT = {
  width: WIDTH - PADDING.left - PADDING.right,
  height: HEIGHT - PADDING.top - PADDING.bottom,
};

const COLOURS = ['#b45309', '#1d4ed8', '#047857'];

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

interface Series {
  name: string;
  colour: string;
  dashed: boolean;
  points: { x: number; y: number }[];
}

function build(series: Series[], maxX: number, maxY: number): string {
  const sx = (x: number): number => PADDING.left + (x / maxX) * PLOT.width;
  const sy = (y: number): number => PADDING.top + PLOT.height - (y / maxY) * PLOT.height;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}" font-family="ui-sans-serif, system-ui, sans-serif" role="img" aria-label="Delivery latency and fan-out time as the number of connected clients grows">`,
  );
  parts.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>`);
  parts.push(
    `<text x="${PADDING.left}" y="26" font-size="15" font-weight="600" fill="#111827">Krikbuzz Live: what one process costs as the crowd grows</text>`,
  );
  parts.push(
    `<text x="${PADDING.left}" y="42" font-size="11" fill="#6b7280">50 to 3,000 WebSocket clients, 30 s a step, one ball every 2.5 s, client and server on the same laptop</text>`,
  );

  // Horizontal grid and y labels.
  const ticks = 5;
  for (let i = 0; i <= ticks; i += 1) {
    const value = (maxY / ticks) * i;
    const y = sy(value);
    parts.push(
      `<line x1="${PADDING.left}" y1="${y.toFixed(1)}" x2="${(PADDING.left + PLOT.width).toFixed(1)}" y2="${y.toFixed(1)}" stroke="#e5e7eb" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${PADDING.left - 10}" y="${(y + 4).toFixed(1)}" font-size="10" fill="#6b7280" text-anchor="end">${Math.round(value)}</text>`,
    );
  }
  parts.push(
    `<text x="18" y="${(PADDING.top + PLOT.height / 2).toFixed(1)}" font-size="11" fill="#374151" text-anchor="middle" transform="rotate(-90 18 ${(PADDING.top + PLOT.height / 2).toFixed(1)})">milliseconds</text>`,
  );

  // X labels at each measured step.
  const xs = [...new Set(series.flatMap((line) => line.points.map((point) => point.x)))].sort(
    (a, b) => a - b,
  );
  for (const x of xs) {
    parts.push(
      `<text x="${sx(x).toFixed(1)}" y="${(PADDING.top + PLOT.height + 20).toFixed(1)}" font-size="10" fill="#6b7280" text-anchor="middle">${x}</text>`,
    );
  }
  parts.push(
    `<text x="${(PADDING.left + PLOT.width / 2).toFixed(1)}" y="${(HEIGHT - 14).toFixed(1)}" font-size="11" fill="#374151" text-anchor="middle">connected clients</text>`,
  );

  // Axes.
  parts.push(
    `<line x1="${PADDING.left}" y1="${(PADDING.top + PLOT.height).toFixed(1)}" x2="${(PADDING.left + PLOT.width).toFixed(1)}" y2="${(PADDING.top + PLOT.height).toFixed(1)}" stroke="#9ca3af" stroke-width="1"/>`,
  );
  parts.push(
    `<line x1="${PADDING.left}" y1="${PADDING.top}" x2="${PADDING.left}" y2="${(PADDING.top + PLOT.height).toFixed(1)}" stroke="#9ca3af" stroke-width="1"/>`,
  );

  // The one-second promise, if it is on the chart at all.
  if (maxY >= 1_000) {
    const y = sy(1_000);
    parts.push(
      `<line x1="${PADDING.left}" y1="${y.toFixed(1)}" x2="${(PADDING.left + PLOT.width).toFixed(1)}" y2="${y.toFixed(1)}" stroke="#dc2626" stroke-dasharray="4 3" stroke-width="1"/>`,
    );
  }

  series.forEach((line, index) => {
    const path = line.points
      .map((point, i) => `${i === 0 ? 'M' : 'L'}${sx(point.x).toFixed(1)},${sy(point.y).toFixed(1)}`)
      .join(' ');
    const dash = line.dashed ? ' stroke-dasharray="5 4"' : '';
    parts.push(
      `<path d="${path}" fill="none" stroke="${line.colour}" stroke-width="2"${dash} stroke-linejoin="round"/>`,
    );
    for (const point of line.points) {
      parts.push(
        `<circle cx="${sx(point.x).toFixed(1)}" cy="${sy(point.y).toFixed(1)}" r="3" fill="${line.colour}"/>`,
      );
    }
    const legendY = PADDING.top + 8 + index * 18;
    parts.push(
      `<line x1="${(PADDING.left + PLOT.width + 14).toFixed(1)}" y1="${legendY}" x2="${(PADDING.left + PLOT.width + 38).toFixed(1)}" y2="${legendY}" stroke="${line.colour}" stroke-width="2"${dash}/>`,
    );
    parts.push(
      `<text x="${(PADDING.left + PLOT.width + 44).toFixed(1)}" y="${legendY + 4}" font-size="10" fill="#374151">${escapeText(line.name)}</text>`,
    );
  });

  parts.push('</svg>');
  return parts.join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const out = argv.includes('--out') ? (argv[argv.indexOf('--out') + 1] as string) : 'docs/ramp.svg';
  const files = argv.filter((arg) => arg.endsWith('.json'));
  if (files.length === 0) throw new Error('give at least one ramp JSON file');

  const series: Series[] = [];
  let index = 0;
  for (const file of files) {
    const data = JSON.parse(await readFile(file, 'utf8')) as RampFile;
    const colour = COLOURS[index % COLOURS.length] as string;
    series.push({
      name: `p95 delivery (${data.label})`,
      colour,
      dashed: false,
      points: data.results.map((row) => ({ x: row.connected, y: row.p95 })),
    });
    series.push({
      name: `p95 fan-out (${data.label})`,
      colour,
      dashed: true,
      points: data.results.map((row) => ({ x: row.connected, y: row.server?.balls.fanoutMs.p95 ?? 0 })),
    });
    index += 1;
  }

  const maxX = Math.max(...series.flatMap((line) => line.points.map((point) => point.x)));
  const maxYData = Math.max(...series.flatMap((line) => line.points.map((point) => point.y)));
  const maxY = Math.max(50, Math.ceil(maxYData / 50) * 50);

  await writeFile(out, `${build(series, maxX, maxY)}\n`, 'utf8');
  console.log(`Wrote ${out} (${series.length} series, up to ${maxX} clients, y to ${maxY} ms)`);
}

main().catch((err: Error) => {
  console.error('chart failed:', err.message);
  process.exit(1);
});
