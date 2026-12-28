let current = () => Date.now();

/** What time it is, in milliseconds. The demo sets this to its data's last day. */
export const nowMs = (): number => current();

export function setClock(fn: () => number): void {
  current = fn;
}
