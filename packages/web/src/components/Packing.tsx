import type { Activity, Bags, OptionalItem, Packing, PackingItem, PackingNote } from "@travel-hub/core";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api } from "../api.ts";
import { dayShort, plural } from "../lib/format.ts";
import { useGet, useSend } from "../lib/hooks.ts";
import { ExternalIcon } from "./icons.tsx";
import { Card, Empty, ErrorNote, Loading } from "./Shell.tsx";

const DOING: Record<Activity, string> = { beach: "Beach or swimming", hiking: "Hiking", snow: "Snow", sport: "Sport", dressy: "Dressing up", camping: "Camping", work: "Work" };
const BAGS: Record<Bags, string> = { carry_on: "Carry-on only", checked: "Checking a bag" };
const DATES: Record<Packing["dates_from"], string> = { booked: "as booked", cheapest: "the cheapest trip right now", window: "the longest this trip could be" };
const small = "btn !min-h-0 px-2 py-0.5 text-[12px] max-sm:!min-h-11";

interface Change {
  path: string;
  body: Record<string, unknown>;
}

/** One change to the list. A tick shows at once; the hub's answer replaces the list when the last change is in. */
function usePackingChange(slug: string) {
  const client = useQueryClient();
  const base = `/api/trips/${encodeURIComponent(slug)}/packing`;
  const mutationKey = ["packing", slug];
  const busy = useIsMutating({ mutationKey }) > 0;
  const change = useMutation<Packing, Error, Change>({
    mutationKey,
    scope: { id: base }, // one after the other, in the order they were pressed
    mutationFn: ({ path, body }) => api<Packing>(`${base}/${path}`, body, "PUT"),
    onMutate: ({ path, body }) => {
      const packed = body.packed;
      if (typeof packed !== "boolean") return;
      const key = decodeURIComponent(path.replace("items/", ""));
      client.setQueryData<Packing>([base], (p) => p && { ...p, sections: p.sections.map((s) => ({ ...s, items: s.items.map((i) => (i.key === key ? { ...i, packed } : i)) })) });
    },
    onSuccess: (p) => {
      if (client.isMutating({ mutationKey }) === 1) client.setQueryData([base], p);
    },
    onError: () => client.invalidateQueries({ queryKey: [base] }),
  });
  const item = (key: string, body: { bring?: boolean | null; packed?: boolean }) => change.mutate({ path: `items/${encodeURIComponent(key)}`, body });
  return { change, item, busy };
}

type Send = ReturnType<typeof usePackingChange>;

/** What to pack for this trip; after it, the two questions that make the next list better. */
export function PackingTab({ slug }: { slug: string }) {
  const { data: p, error, isLoading } = useGet<Packing>(`/api/trips/${encodeURIComponent(slug)}/packing`);
  const send = usePackingChange(slug);
  if (error) return <ErrorNote error={error} />;
  if (isLoading || !p) return <Loading />;
  if (p.phase === "after")
    return (
      <div className="grid gap-4">
        <Debrief key={p.debrief?.at ?? "new"} p={p} send={send} />
        <Proposals p={p} />
      </div>
    );
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <div className="grid gap-4 lg:order-2">
        <TripFacts p={p} send={send} />
        <Offers p={p} send={send} />
      </div>
      <div className="grid gap-4">
        {send.change.error && (
          <p role="alert" className="rounded-md border border-alert bg-alert-wash px-3 py-2 text-[13px]">
            That change wasn't saved: {send.change.error.message}
          </p>
        )}
        <Checklist p={p} send={send} />
        <Proposals p={p} />
      </div>
    </div>
  );
}

function TripFacts({ p, send }: { p: Packing; send: Send }) {
  const { options: o } = p;
  const set = (body: Record<string, unknown>) => send.change.mutate({ path: "options", body });
  const on = o.activities.filter((a) => a.on).map((a) => a.id);
  return (
    <Card title="Packing for">
      <div className="grid gap-3 px-4 pt-2 pb-4 text-[13px]">
        <p>
          <span className="font-medium">
            {plural(p.nights, "night")}, {dayShort(p.starts)} to {dayShort(p.ends)}
          </span>{" "}
          <span className="text-muted">({DATES[p.dates_from]})</span>
        </p>
        <ul className="grid gap-2">
          {p.weather.map((w) => (
            <li key={w.label}>
              <span className="font-medium">{w.label}.</span> {w.text ?? <span className="text-muted">Weather not known yet. {w.missing}</span>}
              {w.text && (
                <span className="block text-[12px] text-muted">
                  {w.basis}
                  {w.source && " · "}
                  {w.source?.url ? (
                    <a className="tap text-accent hover:underline" href={w.source.url} target="_blank" rel="noreferrer">
                      {w.source.label}
                    </a>
                  ) : (
                    w.source?.label
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
        <fieldset>
          <legend className="mb-1 text-[12.5px] text-muted">Bags and laundry</legend>
          <div className="flex flex-wrap gap-1.5">
            {(["carry_on", "checked"] as const).map((b) => (
              <Toggle key={b} on={o.bags === b} onClick={() => set({ bags: o.bags === b && !o.bags_why ? null : b })}>
                {BAGS[b]}
              </Toggle>
            ))}
            <Toggle on={o.laundry} onClick={() => set({ laundry: !o.laundry })}>
              Washing clothes on the way
            </Toggle>
          </div>
          {o.bags_why && <p className="mt-1 text-[12px] text-muted">Because {o.bags_why}</p>}
        </fieldset>
        <fieldset>
          <legend className="mb-1 text-[12.5px] text-muted">What for{o.guessed && ". A guess from the trip's notes and bookings; tap to correct it"}</legend>
          <div className="flex flex-wrap gap-1.5">
            {o.activities.map((a) => (
              <Toggle key={a.id} on={a.on} onClick={() => set({ activities: a.on ? on.filter((x) => x !== a.id) : [...on, a.id] })}>
                {DOING[a.id]}
              </Toggle>
            ))}
          </div>
        </fieldset>
      </div>
    </Card>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`${small} ${on ? "!border-accent bg-accent-wash text-ink" : "text-muted"}`}>
      {children}
    </button>
  );
}

/** Every optional thing they own, every time: the ones that suit the trip first, and none dropped for being unlikely. */
function Offers({ p, send }: { p: Packing; send: Send }) {
  const [showAnswered, setShow] = useState(false);
  if (!p.optional.length) return null;
  const open = p.optional.filter((o) => o.bring === null);
  const answered = p.optional.filter((o) => o.bring !== null);
  return (
    <Card title="Want to bring these?" action={open.length ? `${open.length} to decide` : undefined}>
      {open.length === 0 && <p className="px-4 pt-2 pb-3 text-[13px] text-good">You've decided on all of them.</p>}
      <ul className="mt-1.5 divide-y divide-line-soft">
        {open.map((o) => (
          <Offer key={o.key} o={o} send={send} />
        ))}
      </ul>
      {answered.length > 0 && (
        <div className="border-t border-line-soft px-4 py-2.5 text-[12.5px] text-muted">
          <button type="button" className="tap text-accent hover:underline" aria-expanded={showAnswered} onClick={() => setShow((v) => !v)}>
            {showAnswered ? "Hide" : "Show"} the {answered.length} you've decided on
          </button>
        </div>
      )}
      {showAnswered && (
        <ul className="divide-y divide-line-soft border-t border-line-soft">
          {answered.map((o) => (
            <Offer key={o.key} o={o} send={send} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function Offer({ o, send }: { o: OptionalItem; send: Send }) {
  return (
    <li className="flex items-start gap-3 px-4 py-2 text-[13px]">
      <div className="min-w-0 flex-1 py-0.5">
        <span className="font-medium">{o.name}</span>
        {(o.because ?? o.suits) && <span className="block text-[12.5px] text-muted">{o.because ?? o.suits}</span>}
        <Notes notes={o.notes} />
      </div>
      <fieldset className="flex shrink-0 gap-1.5" aria-label={`Bring ${o.name}?`}>
        <Toggle on={o.bring === true} onClick={() => send.item(o.key, { bring: o.bring === true && !o.because ? null : true })}>
          Yes
        </Toggle>
        <Toggle on={o.bring === false} onClick={() => send.item(o.key, { bring: o.bring === false ? null : false })}>
          No
        </Toggle>
      </fieldset>
    </li>
  );
}

function Notes({ notes }: { notes: PackingNote[] }) {
  if (!notes.length) return null;
  return (
    <ul className="mt-0.5 grid gap-0.5 text-[12.5px]">
      {notes.map((n) => (
        <li key={n.text}>
          {n.check && !n.source && <span className="text-alert">Check this. </span>}
          {n.text}
          {n.source && (
            <>
              {" "}
              <a className="tap whitespace-nowrap text-accent hover:underline [&_svg]:inline" href={n.source.url} target="_blank" rel="noreferrer">
                {n.source.label} <ExternalIcon />
              </a>
              <span className="text-muted">
                {" "}
                read {dayShort(n.source.checked_on)}, {n.source.checked_on.slice(0, 4)}
                {n.check && ", so check it again"}
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function Checklist({ p, send }: { p: Packing; send: Send }) {
  const [showOut, setShowOut] = useState(false);
  const [text, setText] = useState("");
  const packed = p.sections.flatMap((s) => s.items).filter((i) => i.packed).length;
  const add = (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (text.trim()) send.change.mutate({ path: `items/${encodeURIComponent(text.trim().slice(0, 80))}`, body: { bring: true } }, { onSuccess: () => setText("") });
  };
  return (
    <Card title="Checklist" action={p.to_pack ? <span role="status">{packed === p.to_pack ? "All packed" : `${packed} of ${p.to_pack} packed`}</span> : undefined}>
      {!p.files.list.found && (
        <p className="px-4 pt-2 pb-3 text-[13px] text-muted">
          No packing list found. Keep yours as a checklist in <span className="font-medium text-ink">{p.files.list.path}</span>, in your trips folder, and every trip gets its own version of it here. The hub only reads that file.{" "}
          <a className="tap text-accent hover:underline" href="https://github.com/daniel-beachy/travel-hub/blob/main/docs/PACKING.md" target="_blank" rel="noreferrer">
            What it can look like
          </a>
        </p>
      )}
      {p.sections.map((s) => (
        <section key={s.title} className="mt-2 border-t border-line-soft first-of-type:border-t-0" aria-label={s.title}>
          <h3 className="px-4 pt-2.5 pb-1 text-[13px] font-semibold">{s.title}</h3>
          <ul>
            {s.items.map((i) => (
              <Row key={i.key} i={i} send={send} />
            ))}
          </ul>
        </section>
      ))}
      <form onSubmit={add} className="mt-2 flex gap-1.5 border-t border-line-soft px-4 py-3">
        <input className="field min-w-0 flex-1" value={text} maxLength={80} onChange={(e) => setText(e.target.value)} placeholder="Something else, for this trip only" aria-label="Add something for this trip" />
        <button type="submit" className="btn" disabled={!text.trim() || send.busy}>
          Add
        </button>
      </form>
      {p.left_out.length > 0 && (
        <div className="border-t border-line-soft px-4 py-2.5 text-[12.5px]">
          <button type="button" className="tap text-accent hover:underline" aria-expanded={showOut} onClick={() => setShowOut((v) => !v)}>
            {showOut ? "Hide" : "Show"} {plural(p.left_out.length, "item")} left out
          </button>
          {showOut && (
            <ul className="mt-2 grid gap-1.5">
              {p.left_out.map((i) => (
                <li key={i.key} className="flex items-center justify-between gap-3 text-[13px]">
                  <span className="min-w-0">
                    {i.name} <span className="block text-[12.5px] text-muted">{i.why}</span>
                  </span>
                  <button type="button" className={small} onClick={() => send.item(i.key, { bring: i.declined ? null : true })}>
                    {i.declined ? "Put back" : "Bring it"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

function Row({ i, send }: { i: PackingItem; send: Send }) {
  return (
    <li className="flex items-start gap-2 px-4 text-[13.5px] hover:bg-raised">
      <div className="min-w-0 flex-1">
        <label className="flex cursor-pointer items-start gap-3 py-1.5 max-sm:min-h-11 max-sm:items-center">
          <input type="checkbox" className="mt-0.5 size-[18px] shrink-0 accent-accent max-sm:mt-0 max-sm:size-5" checked={i.packed} onChange={(e) => send.item(i.key, { packed: e.target.checked })} />
          <span className="min-w-0">
            <span className={i.packed ? "text-muted line-through" : ""}>{i.name}</span>
            {i.qty !== null && <span className="num ml-1.5 font-semibold">× {i.qty}</span>}
            {i.why && <span className="block text-[12.5px] text-muted">{i.why}</span>}
          </span>
        </label>
        {(i.notes.length > 0 || i.ask) && (
          <div className="-mt-1 pb-1.5 pl-[30px] max-sm:pl-8">
            <Notes notes={i.notes} />
            {i.ask && (
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px]">
                <span className="text-accent">{i.ask}</span>
                <button type="button" className={small} onClick={() => send.item(i.key, { bring: true })}>
                  Yes
                </button>
                <button type="button" className={small} onClick={() => send.item(i.key, { bring: false })}>
                  No
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {!i.ask && (
        <button type="button" className="mt-0.5 shrink-0 rounded px-1.5 py-1 text-[12px] text-muted hover:text-ink max-sm:min-h-11" aria-label={`Leave out ${i.name}`} onClick={() => send.item(i.key, { bring: false })}>
          Leave out
        </button>
      )}
    </li>
  );
}

/** Changes to the owner's own file. They make them; the hub's lists follow a yes right away. */
function Proposals({ p }: { p: Packing }) {
  const send = useSend(({ key, decision }: { key: string; decision: "agreed" | "declined" | null }) => api(`/api/packing/proposals/${encodeURIComponent(key)}`, { decision }, "PUT"));
  if (!p.proposals.length) return null;
  return (
    <Card title="Change your packing list?">
      <ul className="mt-1.5 divide-y divide-line-soft">
        {p.proposals.map((x) => (
          <li key={x.key} className="grid gap-1 px-4 py-2.5 text-[13px]">
            <span className="font-medium">{x.text}</span>
            <span className="text-[12.5px] text-muted">{x.why}</span>
            {x.agreed ? (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  Agreed. {x.edit}, in {p.files.list.path}. That file is yours, so the hub doesn't touch it.
                </span>
                <button type="button" className={small} disabled={send.isPending} onClick={() => send.mutate({ key: x.key, decision: null })}>
                  Undo
                </button>
              </span>
            ) : (
              <span className="mt-0.5 flex gap-1.5">
                <button type="button" className={small} disabled={send.isPending} onClick={() => send.mutate({ key: x.key, decision: "agreed" })}>
                  Yes, on every trip
                </button>
                <button type="button" className={small} disabled={send.isPending} onClick={() => send.mutate({ key: x.key, decision: "declined" })}>
                  No
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {send.error && <p className="px-4 pb-3 text-[13px] text-alert">{send.error.message}</p>}
    </Card>
  );
}

function Debrief({ p, send }: { p: Packing; send: Send }) {
  const d = p.debrief;
  const [editing, setEditing] = useState(!d);
  const [unused, setUnused] = useState<string[]>(d?.unused ?? []);
  const [missed, setMissed] = useState(d?.missed.join(", ") ?? "");
  const names = (keys: string[]) => p.brought.filter((b) => keys.includes(b.key)).map((b) => b.name);
  if (d && !editing)
    return (
      <Card title="How did the packing go?" action={`${d.by ? `${d.by}, ` : ""}${dayShort(d.at)}`}>
        <div className="grid gap-2 px-4 pt-2 pb-4 text-[13px]">
          <dl className="grid gap-2">
          <div>
            <dt className="text-[12.5px] text-muted">Went unused</dt>
            <dd>{names(d.unused).join(", ") || "Nothing"}</dd>
          </div>
          <div>
            <dt className="text-[12.5px] text-muted">Missed</dt>
            <dd>{d.missed.join(", ") || "Nothing"}</dd>
          </div>
          </dl>
          <p className="text-muted">What you missed goes on the lists of trips like this one. What goes unused on three of them gets a question, and is never dropped.</p>
          <div>
            <button type="button" className={small} onClick={() => setEditing(true)}>
              Change the answers
            </button>
          </div>
        </div>
      </Card>
    );
  return (
    <Card title="How did the packing go?">
      <form
        className="grid gap-4 px-4 pt-2 pb-4 text-[13px]"
        onSubmit={(e) => {
          e.preventDefault();
          send.change.mutate({ path: "debrief", body: { unused, missed: missed.split(",") } });
        }}
      >
        {p.brought.length > 0 ? (
          <fieldset>
            <legend className="mb-1.5 font-medium">What did you bring and not use?</legend>
            <div className="flex flex-wrap gap-1.5">
              {p.brought.map((b) => (
                <Toggle key={b.key} on={unused.includes(b.key)} onClick={() => setUnused((u) => (u.includes(b.key) ? u.filter((k) => k !== b.key) : [...u, b.key]))}>
                  {b.name}
                </Toggle>
              ))}
            </div>
          </fieldset>
        ) : (
          <Empty>There was no packing list for this trip.</Empty>
        )}
        <label className="grid gap-1.5">
          <span className="font-medium">What did you wish you had?</span>
          <input className="field w-full max-w-[32rem]" value={missed} onChange={(e) => setMissed(e.target.value)} placeholder="Things, separated by commas" />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="btn btn-primary" disabled={send.busy}>
            {unused.length || missed.trim() ? "Save" : "Nothing to change next time"}
          </button>
          {send.change.error && <span className="text-alert">{send.change.error.message}</span>}
        </div>
      </form>
    </Card>
  );
}

/** Which files hold the owner's lists, for the Setup page. */
export function PackingFilesForm() {
  const saved = useGet<{ list: string; gear: string }>("/api/packing/files").data;
  const [edit, setEdit] = useState<{ list?: string; gear?: string }>({});
  const send = useSend((body: { list: string; gear: string }) => api("/api/packing/files", body, "PUT"));
  if (!saved) return null;
  const now = { ...saved, ...edit };
  const changed = now.list !== saved.list || now.gear !== saved.gear;
  return (
    <form
      className="mt-1.5 flex flex-wrap items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(now, { onSuccess: () => setEdit({}) });
      }}
    >
      <input className="field" value={now.list} onChange={(e) => setEdit({ ...edit, list: e.target.value })} aria-label="Packing list file" />
      <input className="field" value={now.gear} onChange={(e) => setEdit({ ...edit, gear: e.target.value })} aria-label="Gear list file" />
      <button type="submit" className="btn" disabled={!changed || send.isPending}>
        Save
      </button>
      {send.isSuccess && !changed && <span className="text-[12px] text-muted">Saved.</span>}
      {send.error && <span className="text-[12px] text-alert">{send.error.message}</span>}
    </form>
  );
}
