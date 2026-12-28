import { createContext, useContext } from "react";
import { money } from "./format.ts";

/** The currency the prices here are in: the trip's, set by the page around them. */
export const Currency = createContext("USD");

export const useCurrency = (): string => useContext(Currency);

/** `money` in the trip's currency, or in the one given (a booking paid in another). */
export function useMoney(): (cents: number | null | undefined, currency?: string) => string {
  const here = useCurrency();
  return (cents, currency = here) => money(cents, currency);
}
