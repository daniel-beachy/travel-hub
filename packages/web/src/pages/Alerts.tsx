import { useState } from "react";
import type { Alert } from "../api.ts";
import { AlertList } from "../components/AlertList.tsx";
import { Card, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { useGet } from "../lib/hooks.ts";

const PAGE = 30;

export function Alerts() {
  const [all, setAll] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const { data, error, isLoading } = useGet<{ alerts: Alert[] }>(`/api/alerts?limit=200${all ? "&all=1" : ""}`);
  if (error) return <ErrorNote error={error} />;
  return (
    <>
      <PageHeader title="Alerts" sub="New lows, deals, targets hit, cheaper trips, failing checks and pushes from Claude. Trips set to important pushes keep new lows and deals here, off the phone.">
        <label className="field flex cursor-pointer items-center gap-2 text-[13px]">
          <input type="checkbox" checked={all} onChange={(e) => {
              setAll(e.target.checked);
              setShown(PAGE);
            }} className="accent-[var(--accent)]" />
          Show dismissed
        </label>
      </PageHeader>
      <Card>
        {isLoading || !data ? (
          <Loading />
        ) : (
          <>
            <AlertList alerts={data.alerts.slice(0, shown)} empty="No alerts. The first three prices of each date set its baseline; drops after that show here." />
            {data.alerts.length > shown && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-4 py-2.5 text-[12px] text-muted">
                <span>
                  Newest {shown} of {data.alerts.length}
                </span>
                <button type="button" className="btn" onClick={() => setShown((n) => n + PAGE)}>
                  Show {Math.min(PAGE, data.alerts.length - shown)} more
                </button>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
