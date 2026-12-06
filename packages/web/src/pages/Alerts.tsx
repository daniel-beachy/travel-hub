import { useState } from "react";
import type { Alert } from "../api.ts";
import { AlertList } from "../components/AlertList.tsx";
import { Card, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { useGet } from "../lib/hooks.ts";

export function Alerts() {
  const [all, setAll] = useState(false);
  const { data, error, isLoading } = useGet<{ alerts: Alert[] }>(`/api/alerts?limit=200${all ? "&all=1" : ""}`);
  if (error) return <ErrorNote error={error} />;
  return (
    <>
      <PageHeader title="Alerts" sub="New lows, targets hit, cheaper whole trips and failing checks. Each check run sends one push.">
        <label className="field flex cursor-pointer items-center gap-2 text-[13px]">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="accent-[var(--accent)]" />
          Show dismissed
        </label>
      </PageHeader>
      <Card>{isLoading || !data ? <Loading /> : <AlertList alerts={data.alerts} empty="No alerts. The first check of each price sets its baseline; drops after that show here." />}</Card>
    </>
  );
}
