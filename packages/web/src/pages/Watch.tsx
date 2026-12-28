import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, type SeriesView, type Watch } from "../api.ts";
import { CheckNowButton } from "../components/CheckNow.tsx";
import { LineChart } from "../components/LineChart.tsx";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { ago, currencySign, moment, money, parsePrice, priceText } from "../lib/format.ts";
import { useGet } from "../lib/hooks.ts";

export function WatchPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const { data, error, isLoading } = useGet<{ watch: Watch; series: SeriesView[]; page: { title: string | null; lines: string[] } | null }>(`/api/watches/${id}`);
  const [selected, setSelected] = useState<string | null>(null);
  const [allHotels, setAllHotels] = useState(false);
  const [target, setTarget] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => {
    setTarget(data?.watch.target_cents ? priceText(data.watch.target_cents) : "");
  }, [data?.watch.target_cents]);

  const history = useGet<{ history: { observed_at: string; price_cents: number | null }[] }>(selected ? `/api/watches/${id}/history?series=${encodeURIComponent(selected)}` : null);

  if (error) return <ErrorNote error={error} back={{ to: "/watches", label: "Back to watches" }} />;
  if (isLoading || !data) return <Loading />;
  const { watch } = data;
  const isStay = watch.kind === "stay";
  const currency = String(watch.params.currency ?? "USD");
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

  function saveTarget() {
    const cents = target.trim() ? parsePrice(target, currency) : null;
    if (target.trim() && cents === null) setSaveError("That isn't a price this can read. Type it like 450 or 450.50.");
    else void patch({ target_cents: cents });
  }

  return (
    <>
      <PageHeader
        title={watch.label}
        sub={
          <>
            <Link className="tap text-accent hover:underline" to="/watches">
              ← All watches
            </Link>{" "}
            · checked {ago(watch.last_checked_at)} · {watch.active ? `next ${ago(watch.next_check_at)}` : watch.wanted ? "paused" : "off"}
          </>
        }
      >
        <CheckNowButton watchIds={[watch.id]} label="Check this now" />
      </PageHeader>
      {watch.last_error && <p className="mb-4 rounded-md border border-alert bg-alert-wash px-3 py-2 text-[13px]">Last check failed: {watch.last_error}</p>}

      {watch.kind === "page" ? (
        <Card title="What it tracks on the page">
          <p className="px-4 pt-3 text-[13px] text-muted">
            Lines with a price{(watch.params.words as string[] | undefined)?.length ? ` or the words ${(watch.params.words as string[]).join(", ")}` : ""}. When one changes, it shows under Alerts for the team to judge.{" "}
            <a className="tap text-accent hover:underline" href={String(watch.params.url)} target="_blank" rel="noreferrer">
              Open the page
            </a>
          </p>
          {data.page ? (
            <ul className="divide-y divide-line-soft px-4 pt-2 pb-3 text-[13px]">
              {data.page.lines.map((l) => (
                <li key={l} className="py-1.5">
                  {l}
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Not checked yet.</Empty>
          )}
        </Card>
      ) : (
      <div className="grid gap-4">
        <Card title={rows.find((r) => r.series === current)?.label ?? "Price history"}>
          {watch.prices_from && <p className="px-4 pt-1 text-[12px] text-muted">Prices since {moment(watch.prices_from)}, when the search changed. Earlier prices were for a different search.</p>}
          <div className="px-3 pt-2 pb-3">{history.data ? <LineChart points={history.data.history} currency={currency} /> : <Loading />}</div>
        </Card>

        <Card
          title={isStay ? "Hotel and dates, cheapest first" : "Every route and day, cheapest first"}
          action={
            isStay ? (
              <fieldset className="inline-flex overflow-hidden rounded-md border border-line" aria-label="Which hotels">
                {[false, true].map((all) => (
                  <button
                    key={String(all)}
                    type="button"
                    aria-pressed={allHotels === all}
                    className={`px-2.5 py-1 text-[12px] max-sm:py-2.5 ${allHotels === all ? "bg-accent-wash font-medium text-accent" : "text-muted hover:text-ink"}`}
                    onClick={() => setAllHotels(all)}
                  >
                    {all ? `All ${data.series.length}` : `Shortlist ${data.series.filter((s) => s.shortlisted).length}`}
                  </button>
                ))}
              </fieldset>
            ) : undefined
          }
        >
          {isStay && <p className="px-4 pt-1 text-[12px] text-muted">Prices are for the whole stay (Google's nightly price × nights, before taxes).</p>}
          {rows.length === 0 ? (
            <Empty>No prices yet.</Empty>
          ) : (
            <div className="max-h-[70vh] overflow-auto px-2 pt-2 pb-3">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="text-left text-[11.5px] text-muted">
                    <th className="py-1.5 pr-3 pl-2 font-medium">{isStay ? "Hotel and dates" : "Route and day"}</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Now</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Low</th>
                    <th className="py-1.5 pr-3 text-right font-medium max-sm:hidden">High</th>
                    <th className="py-1.5 pr-2 text-right font-medium max-sm:hidden">Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => (
                    <tr key={s.series} className={`cursor-pointer border-t border-line-soft hover:bg-raised ${s.series === current ? "bg-accent-wash" : ""}`} onClick={() => setSelected(s.series)}>
                      <td className="py-1.5 pr-3 pl-2">
                        <button type="button" className="block w-full py-1 text-left" onClick={() => setSelected(s.series)} title={s.label ?? s.series}>
                          <SeriesLabel label={s.label ?? s.series} />
                        </button>
                      </td>
                      <td className="num py-1.5 pr-3 text-right">{money(s.last_price_cents, s.currency)}</td>
                      <td className="num py-1.5 pr-3 text-right text-good">{money(s.low_cents, s.currency)}</td>
                      <td className="num py-1.5 pr-3 text-right text-muted max-sm:hidden">{money(s.high_cents, s.currency)}</td>
                      <td className="num py-1.5 pr-2 text-right text-muted max-sm:hidden">{s.observations}</td>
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
                  {currencySign(currency)}
                  <input
                    inputMode="decimal"
                    className="w-24 bg-transparent outline-none"
                    value={target}
                    placeholder="none"
                    onChange={(e) => setTarget(e.target.value)}
                    aria-invalid={saveError !== null}
                    aria-label={`Target price in ${currency}`}
                  />
                </span>
                <button type="button" className="btn" onClick={saveTarget}>
                  {target.trim() ? "Save target" : "Clear target"}
                </button>
              </span>
            </label>
            {watch.wanted ? (
              <button type="button" className="btn" onClick={() => patch({ active: !watch.active })}>
                {watch.active ? "Pause this watch" : "Resume this watch"}
              </button>
            ) : (
              <p className="text-[12.5px] text-muted sm:pb-1.5">Off: {watch.off_reason ? `${watch.off_reason[0]!.toLowerCase()}${watch.off_reason.slice(1)}. New dates on the trip turn it back on.` : "its trip is booked, done or archived, or no longer has this part."}</p>
            )}
            {saveError && (
              <span role="alert" className="text-[12px] text-alert sm:pb-1.5">
                {saveError}
              </span>
            )}
          </div>
        </Card>
      </div>
      )}
    </>
  );
}

/** "Long hotel name, Sat Mar 6 (5 nights)": the name may wrap or clip; the dates always show. */
function SeriesLabel({ label }: { label: string }) {
  const m = /^(.*), ([A-Z][a-z]{2} [A-Z][a-z]{2} \d+.*)$/.exec(label);
  if (!m) return <span className="line-clamp-2">{label}</span>;
  return (
    <>
      <span className="line-clamp-2">{m[1]}</span>
      <span className="text-[11.5px] text-muted">{m[2]}</span>
    </>
  );
}
