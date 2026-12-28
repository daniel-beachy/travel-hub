import { useState } from "react";
import { api, DEMO } from "../api.ts";
import { PackingFilesForm } from "../components/Packing.tsx";
import { Card, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { DemoSetup } from "../demo/DemoSetup.tsx";
import { ago, moment } from "../lib/format.ts";
import { useGet, useSend, useStatus } from "../lib/hooks.ts";

/** Who the team plans for: names offered for answers and notes. Kept in the private database. */
export function People() {
  const saved = useGet<{ people: string[] }>("/api/people").data?.people;
  const [text, setText] = useState<string | null>(null);
  const send = useSend((people: string[]) => api<{ people: string[] }>("/api/people", { people }, "PUT"));
  const value = text ?? saved?.join(", ") ?? "";
  const names = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const changed = saved !== undefined && names.join(",") !== saved.join(",");
  return (
    <form
      className="mt-1.5 flex flex-wrap items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(names, { onSuccess: () => setText(null) });
      }}
    >
      <input className="field min-w-[14rem]" value={value} onChange={(e) => setText(e.target.value)} placeholder="First names, separated by commas" aria-label="Who's traveling" />
      <button type="submit" className="btn" disabled={!changed || send.isPending}>
        Save
      </button>
      {send.isSuccess && !changed && <span className="text-[12px] text-muted">Saved.</span>}
    </form>
  );
}

function Wake() {
  const q = useGet<{ enabled: boolean; cooldown_hours: number }>("/api/agency/wake");
  if (!q.data) return null;
  return (
    <Row label="Early wake-ups" ok={q.data.enabled ? true : null}>
      {q.data.enabled
        ? `On: when one of the team's price tripwires fires on a trip being planned, the hub starts a trip lead run right away (at most once per trip every ${q.data.cooldown_hours} hours). Otherwise the team runs on its schedule.`
        : "Off: the team runs on its schedule, and a tripwire only pushes to your phone. To let a tripwire start a trip lead run, sign in the claude command line once (run claude in Terminal, then /login), then run"}{" "}
      {!q.data.enabled && <Cmd>npm run th -- agency wake on</Cmd>}
    </Row>
  );
}

export function Row({ label, ok, children }: { label: string; ok: boolean | null; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 border-t border-line-soft px-4 py-3 first:border-t-0 max-sm:grid-cols-1 max-sm:gap-1">
      <div className="flex items-center gap-2 text-[13px] font-medium">
        {ok === null ? (
          <span className="w-2 shrink-0 max-sm:hidden" aria-hidden="true" />
        ) : (
          <span className={`h-2 w-2 shrink-0 rounded-full ${ok ? "bg-good" : "bg-alert"}`} role="img" aria-label={ok ? "Working" : "Needs attention"} />
        )}
        {label}
      </div>
      <div className="min-w-0 text-[13px] text-muted">{children}</div>
    </div>
  );
}

const Cmd = ({ children }: { children: string }) => <code className="rounded bg-raised px-1.5 py-0.5 text-[12px] break-all text-ink">{children}</code>;

/** Only the real hub has anything to set up; the demo's page says what each part does. */
export const Setup = DEMO ? DemoSetup : HubSetup;

function HubSetup() {
  const { data, error } = useStatus();
  const [test, setTest] = useState<string | null>(null);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const n = data.notifications;
  const tools = Object.entries(data.price_tools);
  return (
    <>
      <PageHeader title="Setup" sub="What runs on its own, and whether it's working." />
      <Card>
        <Row label="Schedule" ok={data.schedule.installed}>
          {data.schedule.installed ? (
            <>
              Every {data.schedule.every_minutes} minutes the Mac looks for prices that are due: flights are rechecked every 6 hours, hotels every 12. Checks pause while the Mac sleeps and catch up when it wakes. Last price check {ago(data.last_check_at)}
              {data.next_check_at ? `; the next one is due ${ago(data.next_check_at)}` : ""}.
            </>
          ) : (
            <>
              Not installed. Run <Cmd>npm run th -- schedule install</Cmd>
            </>
          )}
        </Row>
        <Row label="Phone alerts" ok={n.configured}>
          {n.configured ? (
            <div className="grid gap-2">
              <div>
                Price alerts arrive on your phone through the free ntfy app. In the app, subscribe to the topic <Cmd>{n.topic ?? ""}</Cmd>, or{" "}
                <a className="text-accent underline-offset-2 hover:underline" href={n.subscribe_url} target="_blank" rel="noreferrer">
                  open the topic in a browser
                </a>
                . Anyone who knows the topic can read these alerts, so keep it private.
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    setTest(null);
                    try {
                      await api("/api/notify/test", {});
                      setTest("Sent. Check your phone.");
                    } catch (err) {
                      setTest(err instanceof Error ? err.message : String(err));
                    }
                  }}
                >
                  Send a test push
                </button>
                {test && <span className="text-[12px]">{test}</span>}
              </div>
            </div>
          ) : (
            <>
              Not set up. Run <Cmd>npm run th -- notify setup</Cmd>, then subscribe in the ntfy app.
            </>
          )}
        </Row>
        <Row label="Price tools" ok={tools.every(([, v]) => v)}>
          {tools.map(([k, v]) => `${k === "flights" ? "fli (Google Flights)" : "stays (Google Hotels)"} ${v ?? "missing"}`).join(" · ")}. Free and unofficial: if Google changes something they can break; a failing watch alerts after three tries.
          {!tools.every(([, v]) => v) && (
            <>
              {" "}
              Run <Cmd>npm run th -- setup</Cmd>
            </>
          )}
        </Row>
        <Row label="Watches" ok={data.watches.failing.length === 0}>
          {data.watches.active} active of {data.watches.total}.
          {data.watches.failing.map((f) => (
            <div key={f.id} className="text-alert">
              {f.label}: {f.error}
            </div>
          ))}
        </Row>
        <Row label="Who's traveling" ok={null}>
          The names the travel team plans for. The desk and trip pages offer them when you answer a question or leave a note.
          <People />
        </Row>
        <Row label="Packing lists" ok={null}>
          Two Markdown files in your trips folder: what you pack, and the gear you own. Each trip's Packing tab starts from them. The hub reads them and never changes them.
          <PackingFilesForm />
        </Row>
        <Wake />
        <Row label="Claude" ok={null}>
          Claude Code planning sessions use Travel Hub's tools for live searches, date comparisons and saved trips. If they can't see them, run <Cmd>npm run th -- mcp-register</Cmd>
        </Row>
        <Row label="Data" ok={null}>
          Saved on this Mac in <span className="break-all">{data.data_dir}</span>
          {data.last_check_at && <div className="text-faint">Last price saved {moment(data.last_check_at)}</div>}
        </Row>
      </Card>
    </>
  );
}
