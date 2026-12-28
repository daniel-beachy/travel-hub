import { useQueryClient } from "@tanstack/react-query";
import { type Alert, api } from "../api.ts";
import { moment } from "../lib/format.ts";
import { Empty } from "./Shell.tsx";

const KIND: Record<string, string> = {
  trip_best: "Cheaper trip",
  beats_booking: "Beats booking",
  new_low: "New low",
  below_target: "Under target",
  deal: "Deal",
  page_change: "Page changed",
  agent_push: "From Claude",
  urgent_finding: "Urgent",
  results_drop: "Fewer results",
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
        const label = KIND[a.kind] ?? a.kind;
        // The chip already says the kind, so drop "Deal: " from the title.
        const title = a.title.replace(new RegExp(`^${label}:\\s*`, "i"), "");
        const pushed = !!a.notified_at && !a.notify_error;
        const dismiss = dismissable && !a.dismissed_at && (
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
        );
        return (
          <li key={a.id} className={`flex items-start gap-3 px-4 py-2.5 ${a.dismissed_at ? "opacity-60" : ""}`}>
            <span className={`chip mt-0.5 min-w-[6.5rem] justify-center text-center max-sm:hidden ${a.kind === "watch_error" ? "border-alert text-alert" : a.kind === "trip_best" || a.kind === "below_target" || a.kind === "deal" || a.kind === "beats_booking" ? "border-good text-good" : a.kind === "agent_push" || a.kind === "urgent_finding" ? "border-accent text-accent" : ""}`}>{label}</span>
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-medium">
                <span className="mr-1.5 text-[11.5px] font-semibold tracking-wide text-muted uppercase sm:hidden">{label}</span>
                {title}
              </div>
              <div className="text-[13px] text-muted">
                {a.message}
                {url && (
                  <>
                    {" "}
                    <a className="tap text-accent hover:underline" href={url} target="_blank" rel="noreferrer">
                      See it
                    </a>
                  </>
                )}
              </div>
              <div className="mt-0.5 text-[11.5px] text-faint">
                {moment(a.created_at)}
                {a.push_skipped && !pushed ? (
                  <span title={`Not pushed: ${a.push_skipped}`}>{a.push_skipped === "send failed" ? " · push failed" : " · kept off the phone"}</span>
                ) : pushed ? (
                  " · pushed to phone"
                ) : a.notify_error ? (
                  <span title={a.notify_error}>{a.notify_error.startsWith("skipped") ? ` · not pushed (${a.notify_error.replace(/^skipped:\s*/, "")})` : " · push failed, will retry"}</span>
                ) : (
                  " · not pushed yet"
                )}
              </div>
              {dismiss && <div className="mt-1.5 sm:hidden">{dismiss}</div>}
            </div>
            {dismiss && <div className="max-sm:hidden">{dismiss}</div>}
          </li>
        );
      })}
    </ul>
  );
}
