import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const TripIcon = () => (
  <Icon>
    <path d="M3.5 14.5c2.5-7.5 10.5-7.5 13 0" strokeDasharray="2.2 1.8" />
    <circle cx="3.5" cy="14.5" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="16.5" cy="14.5" r="1.8" fill="currentColor" stroke="none" />
  </Icon>
);
export const SlidesIcon = () => (
  <Icon>
    <path d="M2.5 4h15M4 4v8.5h12V4M10 12.5v2M6.5 17l3.5-2.5 3.5 2.5" />
  </Icon>
);
export const DeskIcon = () => (
  <Icon>
    <path d="M3 7.5h14v8.5H3z" />
    <path d="M7.5 7.5V5.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" />
    <path d="M3 11.5h14" />
  </Icon>
);
export const HealthIcon = () => (
  <Icon>
    <path d="M2.5 10.5h3.5l2-4 3 8 2-4h4.5" />
  </Icon>
);
export const EyeIcon = () => (
  <Icon>
    <path d="M2.5 10S5.2 5 10 5s7.5 5 7.5 5-2.7 5-7.5 5-7.5-5-7.5-5z" />
    <circle cx="10" cy="10" r="2.2" />
  </Icon>
);
export const BellIcon = () => (
  <Icon>
    <path d="M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5l1.2 1.5H4.3z" />
    <path d="M8.5 16.5a1.6 1.6 0 0 0 3 0" />
  </Icon>
);
export const GearIcon = () => (
  <Icon>
    <circle cx="10" cy="10" r="2.4" />
    <path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M4.9 15.1l1.4-1.4M13.7 6.3l1.4-1.4" />
  </Icon>
);
export const SunIcon = () => (
  <Icon>
    <circle cx="10" cy="10" r="3.2" />
    <path d="M10 2.5v1.6M10 15.9v1.6M2.5 10h1.6M15.9 10h1.6M4.7 4.7l1.1 1.1M14.2 14.2l1.1 1.1M4.7 15.3l1.1-1.1M14.2 5.8l1.1-1.1" />
  </Icon>
);
export const MoonIcon = () => (
  <Icon>
    <path d="M15.5 12.2A6 6 0 0 1 7.8 4.5a6 6 0 1 0 7.7 7.7z" />
  </Icon>
);
export const RefreshIcon = () => (
  <Icon>
    <path d="M15.5 6.5A6 6 0 0 0 4.2 8.5M4.5 13.5a6 6 0 0 0 11.3-2" />
    <path d="M15.8 3.5v3h-3M4.2 16.5v-3h3" />
  </Icon>
);
export const ExternalIcon = () => (
  <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 2.5h2.5V5M9.3 2.7 5.5 6.5M8.5 7v2.5h-6v-6H5" />
  </svg>
);
