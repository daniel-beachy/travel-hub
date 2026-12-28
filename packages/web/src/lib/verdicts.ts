/**
 * Whose verdicts to show on a hotel: the people set on the Setup page, then anyone else who has left one there.
 * A "no" under a name that has changed since still counts, so it has to be seen to be undone.
 */
export function verdictNames(people: string[], feedback: { who: string }[] | undefined): string[] {
  const names = [...people];
  for (const { who } of feedback ?? []) if (!names.some((n) => n.toLowerCase() === who.toLowerCase())) names.push(who);
  return names;
}
