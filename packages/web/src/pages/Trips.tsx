import { Link } from "react-router";
import type { TripSummary } from "../api.ts";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { ago, money, plural, tripRange } from "../lib/format.ts";
import { useGet } from "../lib/hooks.ts";

export function Trips() {
  const { data, error, isLoading } = useGet<{ trips: TripSummary[] }>("/api/trips");
  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Loading />;
  return (
    <>
      <PageHeader title="Trips" sub="Every trip, priced door to door.">
        {/* The phone's bottom bar has no room for it. */}
        <Link className="btn md:hidden" to="/presentations">
          Presentations
        </Link>
      </PageHeader>
      {data.trips.length === 0 ? (
        <Card>
          <Empty>No trips yet. Plan one with Claude in your travel folder; it saves trips here with the save_trip tool.</Empty>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {data.trips.map((t) => (
            <Link key={t.id} to={`/trips/${t.slug}`} className="card block px-4 py-3.5 hover:border-faint">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-serif text-[18px] leading-snug tracking-tight">{t.name}</div>
                  <div className="mt-0.5 text-[12.5px] text-muted">
                    {tripRange(t.legs[0]!.dates.from, t.legs.at(-1)!.dates.to)} · {t.legs.length} flights{t.stays.length ? ` · ${t.stays.map((s) => s.label).join(", ")}` : ""} · {plural(t.travelers, "traveler")}
                  </div>
                </div>
                <span className="chip">{t.status}</span>
              </div>
              <div className="mt-3 flex items-end justify-between gap-3">
                <div>
                  <div className="eyebrow">{t.status === "planning" ? "Cheapest whole trip" : "Whole trip"}</div>
                  <div className="num text-[22px] font-semibold tracking-tight">{money(t.best_total_cents, t.currency)}</div>
                </div>
                <div className="text-right text-[12px] text-muted">
                  checked {ago(t.last_checked_at)}
                  {t.errors > 0 && <div className="text-alert">{t.errors} watch{t.errors > 1 ? "es" : ""} failing</div>}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
