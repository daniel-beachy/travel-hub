import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, type SeriesView, type Watch } from "../api.ts";
import { CheckNowButton } from "../components/CheckNow.tsx";
import { LineChart } from "../components/LineChart.tsx";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { ago, money } from "../lib/format.ts";
import { useGet } from "../lib/hooks.ts";

export function WatchPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const { data, error, isLoading } = useGet<{ watch: Watch; series: SeriesView[] }>(`/api/watches/${id}`);
  const [selected, setSelected] = useState<string | null>(null);
  const [allHotels, setAllHotels] = useState(false);
  const [target, setTarget] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => {
    setTarget(data?.watch.target_cents ? String(Math.round(data.watch.target_cents / 100)) : "");
  }, [data?.watch.target_cents]);

  const history = useGet<{ history: { observed_at: string; price_cents: number | null }[] }>(selected ? `/api/watches/${id}/history?series=${encodeURIComponent(selected)}` : null);

  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Loading />;
  const { watch } = data;
  const isStay = watch.kind === "stay";
  const rows = data.series
    .filter((s) => !isStay || allHotels || s.shortlisted)
    .sort((a, b) => (a.last_price_cents ?? Number.POSITIVE_INFINITY) - (b.last_price_cents ?? Number.POSITIVE_INFINITY));
  const current = selected ?? rows[0]?.series ?? null;
  if (!selected && current) queueMicrotask(() => setSelected(current));

  async function patch(body: Record<string, unknown>) {
    setSaveError(null);
    try {
      await api(`/api/watches/${watch.id}`, body, "PATCH");
      await client.invalidateQueries();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <PageHeader
        title={watch.label}
        sub={
          <>
            <Link className="text-accent hover:underline" to="/watches">
              Watches
            </Link>{" "}
            · checked {ago(watch.last_checked_at)} · {watch.active ? `next ${ago(watch.next_check_at)}` : "paused"}
          </>
        }
      >
        <CheckNowButton watchIds={[watch.id]} label="Check this now" />
      </PageHeader>
      {watch.last_error && <p className="mb-4 rounded-md border border-alert bg-alert-wash px-3 py-2 text-[13px]">Last check failed: {watch.last_error}</p>}

      <div className="grid gap-4">
        <Card title={rows.find((r) => r.series === current)?.label ?? "Price history"}>
          <div className="px-3 pt-2 pb-3">{history.data ? <LineChart points={history.data.history} /> : <Loading />}</div>
        </Card>

        <Card
          title={isStay ? (allHotels ? "Every hotel seen" : "Shortlisted hotels") : "Every route and day"}
          action={
            isStay ? (
              <button type="button" className="btn" onClick={() => setAllHotels((a) => !a)}>
                {allHotels ? "Shortlist only" : `All ${data.series.length}`}
              </button>
            ) : undefined
          }
        >
          {rows.length === 0 ? (
            <Empty>No prices yet.</Empty>
          ) : (
            <div className="overflow-x-auto px-4 pt-2 pb-3">
              <table className="w-full min-w-[480px] text-[13px]">
                <thead>
                  <tr className="text-left text-[11.5px] text-muted">
                    <th className="py-1.5 pr-3 font-medium">{isStay ? "Hotel and dates" : "Route and day"}</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Now</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Low</th>
                    <th className="py-1.5 pr-3 text-right font-medium">High</th>
                    <th className="py-1.5 text-right font-medium">Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => (
                    <tr key={s.series} className={`cursor-pointer border-t border-line-soft hover:bg-raised ${s.series === current ? "bg-accent-wash" : ""}`} onClick={() => setSelected(s.series)}>
                      <td className="max-w-[340px] truncate py-1.5 pr-3">
                        <button type="button" className="text-left" onClick={() => setSelected(s.series)}>
                          {s.label ?? s.series}
                        </button>
                      </td>
                      <td className="num py-1.5 pr-3 text-right">{money(s.last_price_cents)}</td>
                      <td className="num py-1.5 pr-3 text-right text-good">{money(s.low_cents)}</td>
                      <td className="num py-1.5 pr-3 text-right text-muted">{money(s.high_cents)}</td>
                      <td className="num py-1.5 text-right text-muted">{s.observations}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Settings">
          <div className="flex flex-wrap items-end gap-3 px-4 pt-2 pb-4">
            <label className="grid gap-1 text-[12px] text-muted">
              Target price (alert when anything here drops to it)
              <span className="flex gap-2">
                <span className="field flex items-center gap-1">
                  $
                  <input
                    inputMode="numeric"
                    className="w-24 bg-transparent outline-none"
                    value={target}
                    placeholder="none"
                    onChange={(e) => setTarget(e.target.value.replace(/[^0-9]/g, ""))}
                    aria-label="Target price in dollars"
                  />
                </span>
                <button type="button" className="btn" onClick={() => patch({ target_cents: target ? Number(target) * 100 : null })}>
                  {target ? "Save target" : "Clear target"}
                </button>
              </span>
            </label>
            <button type="button" className="btn" onClick={() => patch({ active: !watch.active })}>
              {watch.active ? "Pause this watch" : "Resume this watch"}
            </button>
            {saveError && <span className="text-[12px] text-alert">{saveError}</span>}
          </div>
        </Card>
      </div>
    </>
  );
}
