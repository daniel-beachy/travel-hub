import { InvalidInput, NotFound } from "@travel-hub/watch";
import { type McpContext, TOOLS } from "./tools.ts";

/**
 * The `travel-hub` MCP server's protocol layer: JSON-RPC 2.0 in, responses
 * out. `th mcp` moves the messages over stdio, one per line.
 */
export const SERVER_NAME = "travel-hub";
export const SERVER_VERSION = "0.1.0";
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `Travel Hub is the user's own trip-planning toolkit and price watcher. It runs on their Mac with free, unofficial Google Flights and Google Hotels data.
Use it for anything it can answer while planning: live flight searches, cheapest fares across a date window (flight_dates), comparing destinations (compare_destinations), hotel searches, and saved trips with their whole-trip ranking.
Money is integer cents. Flight prices are the total for every passenger searched. Hotel prices are Google's nightly price, usually before taxes and fees; stay totals are nightly × nights.
A saved trip (save_trip) watches its legs and stays on a schedule, keeps history and pushes alerts to the user's phone. trip_overview gives the cheapest door-to-door combinations with a breakdown; start there for a saved trip.
Prices come from scraping-style APIs that can break or lag; say so when results look wrong, and send the user to the booking link to confirm before they book.
The hub is also the office of the user's travel agency: scheduled agent runs ask agency_work whether there's anything to do, load agency_context if there is, record themselves with start_run/finish_run, and report through save_finding (things found; an action when the user should act), ask_question, handle_note and set_pick (the best-value hotel). hub_health says whether the price watches are working.`;

type Id = string | number | null;
interface Request {
  jsonrpc?: string;
  id?: Id;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpServer {
  handle(message: unknown): Promise<Record<string, unknown> | null>;
}

const ok = (id: Id, result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: Id, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

export function createMcpServer(ctx: McpContext, options: { log?: (line: string) => void } = {}): McpServer {
  const byName = new Map(TOOLS.map((t) => [t.name, t]));

  async function call(name: string, args: Record<string, unknown>) {
    const tool = byName.get(name);
    if (!tool) return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    try {
      const result = await tool.run(ctx, args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 1) }],
        structuredContent: result && typeof result === "object" && !Array.isArray(result) ? result : { result },
      };
    } catch (err) {
      if (!(err instanceof InvalidInput || err instanceof NotFound)) options.log?.(`${name} failed: ${err instanceof Error ? err.stack : String(err)}`);
      return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
    }
  }

  return {
    async handle(message) {
      if (!message || typeof message !== "object" || Array.isArray(message)) return fail(null, -32600, "Invalid request");
      const req = message as Request;
      const isNotification = req.id === undefined;
      const id = req.id ?? null;
      const params = req.params ?? {};
      switch (req.method) {
        case "initialize": {
          const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSIONS[0]!;
          return ok(id, {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, title: "Travel Hub", version: SERVER_VERSION },
            instructions: INSTRUCTIONS,
          });
        }
        case "ping":
          return isNotification ? null : ok(id, {});
        case "tools/list":
          return ok(id, {
            tools: TOOLS.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              annotations: { readOnlyHint: t.readOnly, destructiveHint: false, idempotentHint: t.readOnly, openWorldHint: t.openWorld ?? false },
            })),
          });
        case "tools/call": {
          const name = typeof params.name === "string" ? params.name : "";
          const args = params.arguments && typeof params.arguments === "object" ? (params.arguments as Record<string, unknown>) : {};
          return ok(id, await call(name, args));
        }
        default:
          if (isNotification) return null;
          return fail(id, -32601, `Method not found: ${String(req.method)}`);
      }
    },
  };
}
