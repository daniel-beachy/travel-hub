import type { ToolRunner } from "../src/index.ts";

/** Synthetic fli/stays answers. `prices` maps "FROM-TO-DATE" to a per-party fare in dollars. */
export function fakeTools(state: {
  fares: Record<string, number>;
  nightly: Record<string, number>;
  failRoutes?: Set<string>;
  /** Hotel searches that fail, as "check_in|check_out". */
  failPairs?: Set<string>;
  /** Google's typical range per "FROM-TO-DATE", in dollars for the party. */
  insights?: Record<string, { low: number; high: number; usual: number }>;
  /** Google's "N% less than usual" per hotel name, or per "name|check_in|check_out". */
  deals?: Record<string, number>;
  /** Google's nightly price with taxes per hotel name. */
  withTaxes?: Record<string, number>;
  /** Hotels' ratings by name (default 4.5; Cheap Inn 3.2). */
  ratings?: Record<string, number>;
}): ToolRunner & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    async json(tool, args) {
      calls.push([tool, ...args]);
      if (tool === "fli" && args[0] === "flights") {
        const [, from, to, date] = args as [string, string, string, string];
        const key = `${from}-${to}-${date}`;
        if (state.failRoutes?.has(key)) throw new Error("boom");
        const price = state.fares[key];
        if (price === undefined) return { success: true, flights: [] };
        const insight = state.insights?.[key];
        // Overnight flights on routes into BCH arrive the next morning.
        const overnight = to === "BCH" && from === "HMB";
        const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
        return {
          success: true,
          ...(insight ? { price_insights: { lowest: price, usual: insight.usual, low: insight.low, high: insight.high, history: [] } } : {}),
          flights: [
            {
              price,
              currency: "USD",
              stops: overnight ? 1 : 0,
              duration: 300,
              booking_url: `https://example.test/${key}`,
              legs: [
                {
                  departure_airport: { code: from },
                  arrival_airport: { code: to },
                  departure_time: `${date}T${overnight ? "22:00" : "08:00"}:00`,
                  arrival_time: `${overnight ? next : date}T${overnight ? "06:00" : "12:00"}:00`,
                  airline: { code: to === "WED" ? "LC" : "XA", name: "Airline" },
                  flight_number: "100",
                },
              ],
            },
            {
              price: price + 150,
              currency: "USD",
              stops: 0,
              duration: 240,
              legs: [
                {
                  departure_airport: { code: from },
                  arrival_airport: { code: to },
                  departure_time: `${date}T10:00:00`,
                  arrival_time: `${date}T14:00:00`,
                  airline: { code: "XA", name: "Airline" },
                  flight_number: "200",
                },
              ],
            },
          ],
        };
      }
      if (tool === "stays" && args[0] === "search") {
        const ci = args[args.indexOf("--check-in") + 1]!;
        const co = args[args.indexOf("--check-out") + 1]!;
        if (state.failPairs?.has(`${ci}|${co}`)) throw new Error("timed out");
        return {
          success: true,
          hotels: Object.entries(state.nightly).map(([name, nightly]) => ({
            name,
            entity_key: `key-${name}`,
            display_price: nightly,
            currency: "USD",
            star_class: 4,
            overall_rating: state.ratings?.[name] ?? (name === "Cheap Inn" ? 3.2 : 4.5),
            review_count: 100,
            deal_pct: state.deals?.[`${name}|${ci}|${co}`] ?? state.deals?.[name] ?? null,
            display_price_with_taxes: state.withTaxes?.[name] ?? null,
            fid: `0x1:0x${(name.length * 4096).toString(16)}`,
            rate_dates: { check_in: ci, check_out: co },
          })),
        };
      }
      throw new Error(`unexpected ${tool} ${args.join(" ")}`);
    },
    async text() {
      return "";
    },
  };
}
