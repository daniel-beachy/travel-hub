import { useQueryClient } from "@tanstack/react-query";
import { type Alert, api } from "../api.ts";
import { moment } from "../lib/format.ts";
import { Empty } from "./Shell.tsx";

const KIND: Record<string, string> = {
  trip_best: "Cheaper trip",
  new_low: "New low",
  below_target: "Under target",
  watch_error: "Check failing",
  summary: "Summary",
};

export function AlertList({ alerts, empty, dismissable = true }: { alerts: Alert[]; empty: string; dismissable?: boolean }) {
  const client = useQueryClient();
  if (alerts.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="divide-y divide-line-soft">
      {alerts.map((a) => {
        const url = (a.data as { url?: string } | null)?.url;
        return (
          <li key={a.id} className={`flex items-start gap-3 px-4 py-2.5 ${a.dismissed_at ? "opacity-60" : ""}`}>
            <span className={`chip mt-0.5 ${a.kind === "watch_error" ? "border-alert text-alert" : a.kind === "trip_best" || a.kind === "below_target" ? "border-good text-good" : ""}`}>{KIND[a.kind] ?? a.kind}</span>
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-medium">{a.title}</div>
              <div className="text-[13px] text-muted">
                {a.message}
                {url && (
                  <>
                    {" "}
                    <a className="text-accent hover:underline" href={url} target="_blank" rel="noreferrer">
                      See it
                    </a>
                  </>
                )}
              </div>
              <div className="mt-0.5 text-[11.5px] text-faint">
                {moment(a.created_at)}
                {a.notified_at && !a.notify_error ? " · pushed to phone" : a.notify_error ? ` · not pushed (${a.notify_error})` : " · not pushed yet"}
              </div>
            </div>
            {dismissable && !a.dismissed_at && (
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  await api(`/api/alerts/${a.id}/dismiss`, {});
                  await client.invalidateQueries();
                }}
              >
                Dismiss
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
