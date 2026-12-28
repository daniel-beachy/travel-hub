import { useLayoutEffect, useRef, useState } from "react";
import { moment, money, moneyCompact } from "../lib/format.ts";

/** A small price-over-time line. The lowest point is marked. */
export function LineChart({ points, currency, height = 180 }: { points: { observed_at: string; price_cents: number | null }[]; currency: string; height?: number }) {
  // Drawn at the card's real width, so the labels keep their size on every screen.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useLayoutEffect(() => {
    if (!box.current) return;
    const seen = new ResizeObserver(([e]) => e && setW(Math.max(260, Math.round(e.contentRect.width))));
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);
  return <div ref={box}><Line points={points} currency={currency} W={W} H={W > 700 ? height + 40 : height} /></div>;
}

function Line({ points, currency, W, H }: { points: { observed_at: string; price_cents: number | null }[]; currency: string; W: number; H: number }) {
  const pts = points.filter((p): p is { observed_at: string; price_cents: number } => p.price_cents !== null);
  if (pts.length < 2) return <p className="py-3 text-center text-[13px] text-muted">{pts.length === 1 ? `One price so far: ${money(pts[0]!.price_cents, currency)}. The line starts after the next check.` : "No prices yet."}</p>;
  const xs = pts.map((p) => Date.parse(p.observed_at));
  const ys = pts.map((p) => p.price_cents);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  let [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  if (y0 === y1) {
    y0 -= 1000;
    y1 += 1000;
  }
  const label = (y: number) => (y < 1_000_000 ? money(Math.round(y / 100) * 100, currency) : moneyCompact(y, currency));
  // Room for the longest price: "SEK 1,234" is wider than "$1,234".
  const pad = { l: Math.max(48, 12 + 6.5 * Math.max(label(y0).length, label(y1).length)), r: 12, t: 12, b: 24 };
  const sx = (x: number) => pad.l + ((x - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
  const sy = (y: number) => pad.t + (1 - (y - y0) / (y1 - y0)) * (H - pad.t - pad.b);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${sx(xs[i]!).toFixed(1)},${sy(p.price_cents).toFixed(1)}`).join("");
  const lowIdx = ys.indexOf(Math.min(...ys));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={`Price from ${money(ys[0]!, currency)} to ${money(ys.at(-1)!, currency)}, low ${money(ys[lowIdx]!, currency)}`}>
      {[y0, (y0 + y1) / 2, y1].map((y) => (
        <g key={y}>
          <line x1={pad.l} x2={W - pad.r} y1={sy(y)} y2={sy(y)} stroke="var(--line-soft)" />
          <text x={pad.l - 6} y={sy(y) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">
            {label(y)}
          </text>
        </g>
      ))}
      <text x={pad.l} y={H - 6} fontSize="11" fill="var(--muted)">
        {moment(pts[0]!.observed_at)}
      </text>
      <text x={W - pad.r} y={H - 6} fontSize="11" fill="var(--muted)" textAnchor="end">
        {moment(pts.at(-1)!.observed_at)}
      </text>
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
      {pts.length <= 60 && pts.map((p, i) => <circle key={p.observed_at} cx={sx(xs[i]!)} cy={sy(p.price_cents)} r="2.2" fill="var(--accent)" />)}
      <circle cx={sx(xs[lowIdx]!)} cy={sy(ys[lowIdx]!)} r="4.5" fill="none" stroke="var(--good)" strokeWidth="2" />
    </svg>
  );
}
