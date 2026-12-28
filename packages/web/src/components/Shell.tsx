import { type ReactNode, useEffect, useState } from "react";
import { Link, NavLink } from "react-router";
import { type Alert, DEMO } from "../api.ts";
import { DemoNote } from "../demo/DemoNote.tsx";
import { useGet } from "../lib/hooks.ts";
import { BellIcon, DeskIcon, EyeIcon, GearIcon, HealthIcon, MoonIcon, SlidesIcon, SunIcon, TripIcon } from "./icons.tsx";

const NAV = [
  { to: "/", label: "Desk", icon: DeskIcon, phone: true },
  { to: "/trips", label: "Trips", icon: TripIcon, phone: true },
  { to: "/presentations", label: "Presentations", icon: SlidesIcon, phone: false },
  { to: "/watches", label: "Watches", icon: EyeIcon, phone: false },
  { to: "/health", label: "Health", icon: HealthIcon, phone: true },
  { to: "/alerts", label: "Alerts", icon: BellIcon, phone: true },
  { to: "/setup", label: "Setup", icon: GearIcon, phone: true },
] as const;

function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? "dark");
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("th-theme", theme);
    } catch {
      // Private browsing: the choice lasts for this visit.
    }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "dark" ? "light" : "dark"))];
}

export function Shell({ children }: { children: ReactNode }) {
  const [theme, toggleTheme] = useTheme();
  const open = useGet<{ alerts: Alert[] }>("/api/alerts?limit=200").data?.alerts.length ?? 0;

  return (
    <div className="min-h-dvh md:pl-52">
      <aside className="shell-side fixed inset-y-0 left-0 hidden w-52 flex-col border-r border-line bg-panel md:flex">
        <div className="px-5 pt-6 pb-5">
          <div className="font-serif text-[19px] leading-none tracking-tight">Travel Hub</div>
          <div className="mt-1.5 text-xs text-faint">Your travel agency</div>
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 px-2.5" aria-label="Main">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13.5px] ${isActive ? "bg-accent-wash font-medium text-accent" : "text-muted hover:bg-raised hover:text-ink"}`
              }
            >
              <Icon />
              <span className="flex-1">{label}</span>
              {to === "/alerts" && open > 0 && <span className="num rounded-full bg-accent px-1.5 text-[11px] font-semibold leading-[18px] text-accent-ink">{open}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-line p-2.5">
          <button
            type="button"
            onClick={toggleTheme}
            className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] text-muted hover:bg-raised hover:text-ink"
          >
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
        </div>
      </aside>

      <header className="shell-header flex items-center justify-between border-b border-line bg-panel px-4 py-2.5 md:hidden">
        <div className="font-serif text-[17px] tracking-tight">Travel Hub</div>
        <button type="button" onClick={toggleTheme} className="-mr-2.5 rounded-md p-3 text-muted" aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>
          {theme === "dark" ? <SunIcon /> : <MoonIcon />}
        </button>
      </header>

      <main className="shell-main mx-auto max-w-[1120px] px-4 pt-5 pb-24 md:px-8 md:pt-8 md:pb-12">
        {DEMO && <DemoNote />}
        {children}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] md:hidden" aria-label="Main">
        {NAV.filter((n) => n.phone).map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === "/"}
            className={({ isActive }) => `relative flex flex-1 flex-col items-center gap-0.5 pt-2 pb-1.5 text-[10px] ${isActive ? "text-accent" : "text-muted"}`}
          >
            <Icon />
            {label}
            {to === "/alerts" && open > 0 && <span className="absolute top-1 left-1/2 ml-1.5 h-2 w-2 rounded-full bg-accent" aria-hidden="true" />}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

export function PageHeader({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  useTitle(title);
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h1 className="font-serif text-[26px] leading-tight tracking-tight">{title}</h1>
        {sub && <div className="mt-0.5 text-[13px] text-muted">{sub}</div>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function Card({ title, action, children, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 pt-3.5">
          <h2 className="eyebrow">{title}</h2>
          {action && <div className="text-xs text-muted">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-8 text-center text-[13px] text-muted">{children}</p>;
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title === "Travel Hub" ? title : `${title} · Travel Hub`;
  }, [title]);
}

/** An error in place of a page. A 404 from the API gets a plain explanation and a way back. */
export function ErrorNote({ error, back }: { error: unknown; back?: { to: string; label: string } }) {
  const missing = error instanceof Error && "status" in error && error.status === 404;
  useTitle(missing ? "Not found" : "Error");
  return (
    <div role="alert" className="card px-4 py-6 text-center">
      <p className="text-[14px] font-medium">{missing ? "This doesn't exist, or it was removed." : "Something went wrong."}</p>
      {!missing && <p className="mt-1 text-[13px] text-muted">{error instanceof Error ? error.message : String(error)}</p>}
      {back && (
        <Link to={back.to} className="btn mt-4">
          {back.label}
        </Link>
      )}
    </div>
  );
}

export function NotFound() {
  return <ErrorNote error={Object.assign(new Error("Not found"), { status: 404 })} back={{ to: "/", label: "Back to the desk" }} />;
}

export function Loading() {
  return <p className="py-10 text-center text-[13px] text-muted">Loading…</p>;
}
