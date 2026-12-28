import type { DealRating, HotelProfile } from "@travel-hub/core";
import { DEMO } from "../api.ts";
import { ExternalIcon } from "./icons.tsx";

const WORD: Record<DealRating["verdict"], string> = { great: "Great deal", good: "Good price", typical: "Typical", high: "High", unknown: "" };

/** Only great, good and high are worth a mark; typical and unknown stay quiet. */
export function dealWorthShowing(d: DealRating | null | undefined): d is DealRating {
  return !!d && (d.verdict === "great" || d.verdict === "good" || d.verdict === "high");
}

/** "Great deal · 31% under usual", coloured by verdict. A button: tapping it shows the rating's full reason, which the parent renders under `controls`. */
export function DealMark({ deal, short = false, open, onToggle, controls }: { deal: DealRating | null | undefined; short?: boolean; open: boolean; onToggle: () => void; controls: string }) {
  if (!dealWorthShowing(deal)) return null;
  const tone = deal.verdict === "high" ? "text-alert" : "text-good";
  const pct = deal.under_usual_pct;
  const pctText = pct === null || Math.abs(pct) < 5 ? "" : pct > 0 ? `${pct}% under usual` : `${-pct}% over usual`;
  const word = deal.verdict === "great" ? "great" : deal.verdict === "good" ? "good" : "high";
  const text = short ? `${word}${pct !== null && Math.abs(pct) >= 5 ? (pct > 0 ? ` −${pct}%` : ` +${-pct}%`) : ""}` : [WORD[deal.verdict], pctText].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      className={`cursor-pointer text-[11px] whitespace-nowrap hover:underline max-sm:min-h-11 max-sm:min-w-11 ${tone} ${deal.verdict === "great" ? "font-semibold" : ""} ${open ? "underline" : ""}`}
      title={deal.summary}
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
    >
      {text}
    </button>
  );
}

const LINK_LABEL: Record<string, string> = { google_photos: "Photos", google_maps: "Map", tripadvisor: "TripAdvisor", google_hotels: "Google Hotels" };
const LINK_ORDER = ["google_photos", "google_maps", "tripadvisor", "google_hotels"];

/** Photos, map and reviews first, then the profile's own links. */
export function HotelLinks({ links, only }: { links: Record<string, string>; only?: string[] }) {
  // The demo's hotels don't exist, so photos, maps and reviews would show somebody else's.
  if (DEMO) return only ? null : <p className="text-[12.5px] text-muted">In the real hub, photos, a map and reviews open from here. This hotel is made up.</p>;
  const keys = Object.keys(links).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const shown = only ? keys.filter((k) => only.includes(k)) : keys;
  if (shown.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-x-2.5 gap-y-0.5 max-sm:gap-x-4">
      {shown.map((k) => (
        <a key={k} className="tap inline-flex items-center gap-0.5 text-accent hover:underline max-sm:min-h-11" href={links[k]} target="_blank" rel="noreferrer">
          {LINK_LABEL[k] ?? k.replace(/_/g, " ")} <ExternalIcon />
        </a>
      ))}
    </span>
  );
}

function rank(k: string): number {
  const i = LINK_ORDER.indexOf(k);
  return i === -1 ? LINK_ORDER.length : i;
}

/** A hotel's research: bed, location, offerings, pros and cons, notes. */
export function HotelProfileView({ profile, note }: { profile: HotelProfile | null; note?: string | null }) {
  const lines: [string, string][] = [];
  if (profile?.bed) lines.push(["Bed", profile.bed]);
  if (profile?.location) lines.push(["Location", profile.location]);
  if (note) lines.push(["For this trip", note]);
  const lists: [string, string[], string][] = [
    ["Has", profile?.offerings ?? [], ""],
    ["Pros", profile?.pros ?? [], "text-good"],
    ["Cons", profile?.cons ?? [], "text-alert"],
  ];
  const empty = lines.length === 0 && lists.every(([, l]) => l.length === 0) && !profile?.notes;
  if (empty) return <p className="text-[12.5px] text-muted">No research saved yet. Claude adds bed type, pros and cons with set_hotel_info.</p>;
  return (
    <div className="grid gap-1.5 text-[12.5px]">
      {lines.map(([k, v]) => (
        <div key={k}>
          <span className="text-muted">{k}: </span>
          {v}
        </div>
      ))}
      <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-3">
        {lists
          .filter(([, l]) => l.length > 0)
          .map(([k, l, tone]) => (
            <div key={k}>
              <div className={`text-[11.5px] font-medium ${tone || "text-muted"}`}>{k}</div>
              <ul className="list-disc pl-4">
                {l.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          ))}
      </div>
      {profile?.notes && <p className="whitespace-pre-line text-muted">{profile.notes}</p>}
    </div>
  );
}
