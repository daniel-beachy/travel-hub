import { DEMO } from "../api.ts";
import { useCheckNow, useStatus } from "../lib/hooks.ts";
import { RefreshIcon } from "./icons.tsx";

/** Starts a price check and shows it running; the page refreshes when it ends. */
export function CheckNowButton(props: { trip?: string; watchIds?: number[]; label?: string }) {
  if (DEMO) return <span className="text-[12.5px] text-muted">Price checks are off in the demo.</span>;
  return <CheckNow {...props} />;
}

function CheckNow({ trip, watchIds, label = "Check prices now" }: { trip?: string; watchIds?: number[]; label?: string }) {
  const status = useStatus();
  const check = useCheckNow();
  const running = status.data?.checking || check.isPending;
  return (
    <div className="flex items-center gap-2">
      {check.error && <span className="text-[12px] text-alert">{check.error.message}</span>}
      <button type="button" className="btn btn-primary" disabled={running} onClick={() => check.mutate({ trip, watch_ids: watchIds })}>
        <span className={running ? "animate-spin" : ""}>
          <RefreshIcon />
        </span>
        {running ? "Checking… (a minute or two)" : label}
      </button>
    </div>
  );
}
