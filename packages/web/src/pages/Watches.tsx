import { Link } from "react-router";
import type { WatchSummary } from "../api.ts";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { ago, money } from "../lib/format.ts";
import { useGet } from "../lib/hooks.ts";

const KIND: Record<string, string> = { flight: "Flights", stay: "Stays", page: "Web page" };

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
            {[...data.watches].sort((a, b) => Number(b.active) - Number(a.active)).map((w) => (
              <li key={w.id}>
                <Link to={`/watches/${w.id}`} className="flex items-start gap-4 px-4 py-3 hover:bg-raised">
                  <div className="min-w-0 flex-1">
                    <div className="line-clamp-2 text-[13.5px] font-medium">{w.label}</div>
                    <div className="text-[12px] text-muted">
                      {KIND[w.kind] ?? w.kind} · {w.kind === "page" ? "price changes tracked" : `${w.series_count} prices tracked`} · {every(w.interval_minutes)} · checked {ago(w.last_checked_at)}
                      {!w.active && <span className="chip ml-2">{w.wanted ? "paused" : "off"}</span>}
                      {!w.wanted && w.off_reason && <span className="ml-2">{w.off_reason}</span>}
                    </div>
                    {w.kind !== "page" && w.cheapest?.label && (
                      <div className="mt-0.5 line-clamp-2 text-[12px] text-muted">
                        {w.kind === "stay" ? "Cheapest stay of every hotel seen: " : "Cheapest: "}
                        {w.cheapest.label}
                      </div>
                    )}
                    {w.last_error && <div className="line-clamp-2 text-[12px] text-alert">Last check failed: {w.last_error}</div>}
                  </div>
                  <div className={w.kind === "page" ? "hidden" : "shrink-0 text-right"}>
                    <div className="num text-[15px] font-semibold">{money(w.cheapest?.price_cents, w.currency)}</div>
                    <div className="text-[11.5px] text-muted">{w.target_cents ? `target ${money(w.target_cents, w.currency)}` : w.kind === "stay" ? "whole stay" : "for all travelers"}</div>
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
