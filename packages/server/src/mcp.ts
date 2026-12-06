import { createInterface } from "node:readline";
import { createMcpServer } from "@travel-hub/core";
import { openContext } from "./context.ts";
import { hubStatus } from "./status.ts";

/**
 * `th mcp`: the MCP server over stdio, one JSON-RPC message per line.
 * Nothing else may write to stdout, so console output goes to stderr.
 */
export async function runMcpServer(): Promise<number> {
  console.log = (...args: unknown[]) => console.error(...args);
  const ctx = await openContext({ log: (line) => console.error(line) });
  const server = createMcpServer({ deps: ctx.deps, status: () => hubStatus(ctx) }, { log: (line) => console.error(line) });
  const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  let queue = Promise.resolve();
  lines.on("line", (line) => {
    if (!line.trim()) return;
    queue = queue.then(async () => {
      let response: Record<string, unknown> | null;
      try {
        response = await server.handle(JSON.parse(line));
      } catch (err) {
        response =
          err instanceof SyntaxError
            ? { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }
            : { jsonrpc: "2.0", id: null, error: { code: -32603, message: err instanceof Error ? err.message : "Internal error" } };
      }
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    });
  });
  await new Promise<void>((done) => lines.once("close", done));
  await queue;
  ctx.close();
  return 0;
}
