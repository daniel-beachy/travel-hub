#!/usr/bin/env node
import { main } from "../src/cli.ts";

// Let stdout drain before exiting: process.exit() cuts piped output at 64 KB.
const exit = (code) => process.stdout.write("", () => process.exit(code));

main(process.argv.slice(2)).then(
  (code) => exit(code ?? 0),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    exit(1);
  },
);
