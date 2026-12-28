import { docLink, type Presentation } from "../api.ts";
import { ago } from "../lib/format.ts";

/** One trip's presentations, each with its links: on the trip's page and on the page that lists them all. */
export function PresentationList({ slug, items }: { slug: string; items: Presentation[] }) {
  return (
    <ul className="divide-y divide-line-soft">
      {items.map((p) => (
        <li key={p.folder} className="px-4 py-3">
          <div className="font-medium">{p.title}</div>
          {p.summary && <p className="mt-0.5 text-[12.5px] text-muted">{p.summary}</p>}
          <div className="mt-1.5 flex flex-wrap gap-x-4 text-[12.5px]">
            <a className="tap text-accent hover:underline" {...docLink(`/api/trips/${encodeURIComponent(slug)}/presentation/${encodeURIComponent(p.folder)}/`)}>
              Open the saved copy
            </a>
            {/* Short on a phone, so the links stay side by side: stacked, their 44 px tap areas would cover each other. */}
            {p.artifact_url && (
              <a className="tap text-accent hover:underline" href={p.artifact_url} target="_blank" rel="noreferrer">
                Open on Claude<span className="max-sm:hidden"> (with your votes)</span>
              </a>
            )}
            <span className="text-faint">updated {ago(p.modified)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
