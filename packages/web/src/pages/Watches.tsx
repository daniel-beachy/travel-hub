import { Link } from "react-router";
import type { WatchSummary } from "../api.ts";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { ago, money } from "../lib/format.ts";
import { useGet } from "../lib/hooks.ts";

const KIND: Record<string, string> = { flight: "Flights", stay: "Stays" };

function every(minutes: number): string {
  return minutes % 60 === 0 ? `every ${minutes / 60} h` : `every ${minutes} min`;
}

export function Watches() {
  const { data, error, isLoading } = useGet<{ watches: WatchSummary[] }>("/api/watches");
  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Loading />;
  return (
    <>
      <PageHeader title="Watches" sub="Everything Travel Hub checks on a schedule. A trip creates its own; Claude can add targets." />
      <Card>
        {data.watches.length === 0 ? (
          <Empty>No watches yet.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {data.watches.map((w) => (
              <li key={w.id}>
                <Link to={`/watches/${w.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-4 py-3 hover:bg-raised">
                  <div className="min-w-0">
                    <div className="truncate text-[13.5px] font-medium">{w.label}</div>
                    <div className="text-[12px] text-muted">
                      {KIND[w.kind] ?? w.kind} · {w.series_count} prices tracked · {every(w.interval_minutes)} · checked {ago(w.last_checked_at)}
                      {!w.active && <span className="chip ml-2">paused</span>}
                    </div>
                    {w.last_error && <div className="truncate text-[12px] text-alert">Last check failed: {w.last_error}</div>}
                  </div>
                  <div className="text-right">
                    <div className="num text-[15px] font-semibold">{money(w.cheapest?.price_cents)}</div>
                    <div className="text-[11.5px] text-muted">
                      {w.cheapest?.label ? <span className="hidden sm:inline">{w.cheapest.label} · </span> : null}
                      {w.target_cents ? `target ${money(w.target_cents)}` : "cheapest now"}
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
