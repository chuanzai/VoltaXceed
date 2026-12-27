// Minimal, safe, zero-CDN Markdown renderer for chat messages.
// Escapes all HTML before applying inline syntax; code fences are tokenized first so their content stays verbatim.
function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function mdInline(src) {
  const codes = [];
  // Inline code spans first.
  let s = src.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(`<code>${escapeHtml(c)}</code>`);
    return `\u0000C${codes.length - 1}\u0000`;
  });
  // Escape non-code HTML.
  s = escapeHtml(s);
  // Links [label](url) — http/https/mailto only.
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, label, url) => {
    if (/^(https?:\/\/|mailto:)/i.test(url)) return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    return m;
  });
  // Bold / italic / strikethrough.
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
       .replace(/__([^_]+)__/g, "<strong>$1</strong>")
       .replace(/~~([^~]+)~~/g, "<del>$1</del>")
       .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
       .replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  // Restore inline code tokens (which were escaped like any text, \u0000 survives escapeHtml).
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, i) => codes[Number(i)] || "");
  return s;
}

function mdRenderTable(lines, start) {
  const parseRow = line => {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map(c => mdInline(c.trim()));
  };
  const header = parseRow(lines[start]);
  const sep = lines[start + 1].trim();
  if (!/^\|?[\s:|-]+\|?$/.test(sep) || !sep.includes("-")) return null;
  let i = start + 2;
  const rows = [];
  while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
    rows.push(parseRow(lines[i]));
    i++;
  }
  let html = "<table><thead><tr>" + header.map(h => `<th>${h}</th>`).join("") + "</tr></thead><tbody>";
  for (const r of rows) html += "<tr>" + r.map(c => `<td>${c}</td>`).join("") + "</tr>";
  html += "</tbody></table>";
  return { html, next: i };
}

function renderMarkdown(text) {
  if (!text) return "";
  const raw = String(text).replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  let out = [];
  let i = 0;
  let para = [];
  const flushPara = () => {
    if (para.length) {
      out.push("<p>" + para.map(l => mdInline(l)).join("<br>") + "</p>");
      para = [];
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)(.*)$/);
    if (fence) {
      flushPara();
      const marker = fence[1];
      const lang = (fence[2] || "").trim().split(/\s+/)[0] || "code";
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        body.push(lines[i]);
        i++;
      }
      i++; // skip closing fence (or EOF)
      out.push(`<pre><div class="code-head"><span>${escapeHtml(lang)}</span><button type="button" class="code-copy" data-code="${encodeURIComponent(body.join("\n"))}">Copy</button></div><code>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }
    if (line.trim() === "") { flushPara(); i++; continue; }

    const h = line.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      flushPara();
      const lv = h[1].length;
      out.push(`<h${lv}>${mdInline(h[2].replace(/\s+#+\s*$/, ""))}</h${lv}>`);
      i++; continue;
    }
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) { flushPara(); out.push("<hr>"); i++; continue; }

    if (line.trim().startsWith(">")) {
      flushPara();
      const q = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        q.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      out.push("<blockquote>" + q.map(x => mdInline(x)).join("<br>") + "</blockquote>");
      continue;
    }

    const ul = line.match(/^\s*[-*+]\s+(.+)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (ul || ol) {
      flushPara();
      const ordered = !!ol;
      const tag = ordered ? "ol" : "ul";
      const re = ordered ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/;
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(re);
        if (m) { items.push(`<li>${mdInline(m[1])}</li>`); i++; continue; }
        // Indented continuation line inside list item.
        if (items.length && /^\s{2,}\S/.test(lines[i]) && lines[i].trim() !== "") {
          items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, "<br>" + mdInline(lines[i].trim()) + "</li>");
          i++; continue;
        }
        break;
      }
      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && lines[i + 1].includes("-")) {
      const t = mdRenderTable(lines, i);
      if (t) { flushPara(); out.push(t.html); i = t.next; continue; }
    }

    para.push(line);
    i++;
  }
  flushPara();
  return out.join("");
}
