import { randomBytes } from "node:crypto";
import type { Notifier } from "@travel-hub/watch";
import type { SecretStore } from "./secrets.ts";

export const NTFY_TOPIC_KEY = "ntfy-topic";
export const ntfyServer = () => (process.env.TH_NTFY_SERVER ?? "https://ntfy.sh").replace(/\/$/, "");

/** A hard-to-guess topic: anyone who knows it can read the pushes. */
export function newTopic(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const bytes = randomBytes(20);
  return `th-${[...bytes].map((b) => alphabet[b % 32]).join("")}`;
}

/** Publishes with ntfy's JSON API, which keeps UTF-8 titles intact. */
export function ntfyNotifier(topic: string, server = ntfyServer()): Notifier {
  return {
    async send(p) {
      const res = await fetch(server, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic, title: p.title, message: p.message, tags: p.tags, priority: p.priority, click: p.click }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`ntfy answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    },
  };
}

export async function loadNotifier(secrets: SecretStore): Promise<{ notifier: Notifier | null; topic: string | null }> {
  const topic = await secrets.get(NTFY_TOPIC_KEY).catch(() => null);
  return { notifier: topic ? ntfyNotifier(topic) : null, topic };
}
