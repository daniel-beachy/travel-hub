import { addDays, dayAt } from "@travel-hub/core/dates";

let current = () => Date.now();
let zone: string | undefined;

/** What time it is, in milliseconds. The demo sets this to its data's last day. */
export const nowMs = (): number => current();

/** The calendar day it is, or was or will be some days away, where the reader is (YYYY-MM-DD). */
export const todayPlus = (days = 0): string => addDays(dayAt(new Date(nowMs()), zone), days);

export function setClock(fn: () => number, timeZone?: string): void {
  current = fn;
  zone = timeZone;
}
