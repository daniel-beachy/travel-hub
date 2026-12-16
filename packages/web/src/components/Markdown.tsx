import { Marked } from "marked";
import { useMemo } from "react";

// Notebook files are written by planning sessions and agents, partly from web pages:
// raw HTML is shown as text and only web and mail links are kept.
const md = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html: ({ text }) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      if (!/^(https?:|mailto:)/i.test(href)) return label;
      const t = title ? ` title="${title.replace(/"/g, "&quot;")}"` : "";
      return `<a href="${href.replace(/"/g, "%22")}"${t} target="_blank" rel="noreferrer">${label}</a>`;
    },
    image: ({ text }) => text,
  },
});

export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const html = useMemo(() => md.parse(text, { async: false }) as string, [text]);
  // biome-ignore lint/security/noDangerouslySetInnerHtml: rendered from Markdown with raw HTML escaped and links limited to http(s) and mailto.
  return <div className={`prose-md ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
