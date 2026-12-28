import type { Readiness, ReadinessItem } from "@travel-hub/core";
import { useState } from "react";
import { api } from "../api.ts";
import { dayShort, plural } from "../lib/format.ts";
import { useSend } from "../lib/hooks.ts";
import { ExternalIcon } from "./icons.tsx";
import { Card } from "./Shell.tsx";
import { dueText } from "./Team.tsx";

/** How many items are open and due within two weeks, or overdue. */
export const readinessAttention = (r: Readiness) => r.items.filter((i) => i.soon).length;

/** The button that settles an item, in the words of its question. */
const YES: Record<ReadinessItem["kind"], string> = { passport: "Yes, it's valid", entry: "Done", name: "Yes, they match", insurance: "Looked at it", transfer: "Sorted", bags: "Sorted", clock: "Checked" };
/** The kinds an owner may simply not need. */
const CAN_SKIP = new Set<ReadinessItem["kind"]>(["entry", "insurance", "transfer", "bags"]);

/** What's left to settle before the trip that no booking shows: passports, entry forms, insurance, rides, bags, clocks. */
export function ReadinessCard({ readiness, slug }: { readiness: Readiness; slug: string }) {
  const [showDone, setShowDone] = useState(false);
  const { items, flights } = readiness;
  if (!items.length) return null;
  const open = items.filter((i) => i.status === "open");
  const done = items.filter((i) => i.status !== "open");
  const held = flights.filter((f) => !f.ready_to_book);
  return (
    <Card title="Ready to go?" action={open.length ? `${done.length} of ${items.length} settled` : undefined}>
      {held.length > 0 && (
        <p className="border-b border-line-soft px-4 py-2.5 text-[13px]">
          <span className="font-medium">Don't book yet: {held.map((f) => f.label).join(", ")}.</span> <span className="text-muted">{held[0]!.why}.</span>
        </p>
      )}
      {open.length === 0 ? (
        <p className="px-4 py-2.5 text-[13px] text-good">Everything on the list is settled.</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {open.map((i) => (
            <Row key={i.key} item={i} slug={slug} />
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <div className="border-t border-line-soft px-4 py-2.5 text-[12.5px] text-muted">
          <button type="button" className="tap text-accent hover:underline" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            {showDone ? "Hide" : "Show"} {plural(done.length, "settled item")}
          </button>
        </div>
      )}
      {showDone && (
        <ul className="divide-y divide-line-soft border-t border-line-soft">
          {done.map((i) => (
            <Row key={i.key} item={i} slug={slug} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function Row({ item: i, slug }: { item: ReadinessItem; slug: string }) {
  const send = useSend((body: { status: ReadinessItem["status"]; rule_checked?: boolean }) => api(`/api/trips/${encodeURIComponent(slug)}/readiness/${encodeURIComponent(i.key)}`, body, "PUT"));
  const open = i.status === "open";
  const chip = i.status === "ok" ? { label: "OK", tone: "border-good text-good" } : i.status === "not_needed" ? { label: "Not needed", tone: "text-muted" } : i.waits ? { label: "Later", tone: "text-muted" } : i.check ? { label: "Check this", tone: "border-alert text-alert" } : { label: "To do", tone: "border-accent text-accent" };
  const settle = (status: ReadinessItem["status"]) => send.mutate({ status, rule_checked: i.check !== null });
  return (
    <li className="flex items-start gap-3 px-4 py-2.5 text-[13px] max-sm:flex-col max-sm:gap-1.5">
      <span className={`chip mt-0.5 min-w-[5.5rem] shrink-0 justify-center ${chip.tone}`}>{chip.label}</span>
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{i.title}</span>
          {open && !i.waits && i.due_on && <span className={`text-[12.5px] ${i.soon ? "font-medium text-alert" : "text-muted"}`}>{dueText(i.due_on)}</span>}
        </div>
        {i.check && <p>{i.check} Read the official page before you answer.</p>}
        <p className="text-[12.5px] text-muted">
          {i.detail} {i.action && !i.check && `${i.action}.`}
        </p>
        {i.sources.length > 0 && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
            {i.sources.map((s) => (
              <li key={s.url}>
                <a className="tap text-accent hover:underline [&_svg]:inline" href={s.url} target="_blank" rel="noreferrer">
                  {s.label} <ExternalIcon />
                </a>
                {s.checked_on && (
                  <span className="text-muted">
                    {" "}
                    read {dayShort(s.checked_on)}, {s.checked_on.slice(0, 4)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {i.answer && (
          <p className="text-[12.5px] text-muted">
            {i.answer.by ? `${i.answer.by}, ` : "Answered "}
            {dayShort(i.answer.at)}
            {i.answer.note && `: ${i.answer.note}`}
          </p>
        )}
        {(open ? !i.waits : i.answer !== null) && (
          <div className="mt-0.5 flex flex-wrap gap-1.5">
            {open ? (
              <>
                <button type="button" className="btn !min-h-0 px-2 py-0.5 text-[12px] max-sm:!min-h-11" disabled={send.isPending} onClick={() => settle("ok")}>
                  {i.check ? "I read it, all good" : YES[i.kind]}
                </button>
                {CAN_SKIP.has(i.kind) && (
                  <button type="button" className="btn !min-h-0 px-2 py-0.5 text-[12px] max-sm:!min-h-11" disabled={send.isPending} onClick={() => settle("not_needed")}>
                    Not needed
                  </button>
                )}
              </>
            ) : (
              <button type="button" className="btn !min-h-0 px-2 py-0.5 text-[12px] max-sm:!min-h-11" disabled={send.isPending} onClick={() => settle("open")}>
                Ask again
              </button>
            )}
          </div>
        )}
        {send.error && <p className="text-alert">{send.error.message}</p>}
      </div>
    </li>
  );
}
