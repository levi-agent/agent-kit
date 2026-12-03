// A decision memo or a task description (Markdown) as the panel's own HTML: a numbered list becomes the
// steps box, a link opens outside (the frame cannot navigate), everything else is escaped. Pure.
import { icon } from './icons'
import { labelOf } from './rows'

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** A link the frame opens through Orca (frame.ts listens for `data-url`). */
export function link(url: string, label: string, cls = 'hh-lnk'): string {
  return `<a class="${cls}" href="${esc(url)}" data-url="${esc(url)}">${esc(label)}${icon('external-link')}</a>`
}

function urlLabel(url: string): string {
  try {
    const u = new URL(url)
    return u.pathname.length > 1 || u.search ? labelOf(u, true) : u.host
  } catch {
    return url
  }
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g

/** Inline Markdown: code, bold, [text](url) and bare URLs. The text is escaped first. */
export function inline(text: string): string {
  const parts: string[] = []
  const keep = (html: string) => `\u0000${parts.push(html) - 1}\u0000`
  let t = text
    .replace(/`([^`]+)`/g, (_, c: string) => keep(`<code class="hh-code">${esc(c)}</code>`))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label: string, url: string) => keep(link(url, label)))
    .replace(URL_RE, (raw) => {
      const url = raw.replace(/[.,;:!?]+$/, '')
      return keep(link(url, urlLabel(url))) + raw.slice(url.length)
    })
  t = esc(t)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>')
  return t.replace(/\u0000(\d+)\u0000/g, (_, i: string) => parts[Number(i)])
}

/** Block Markdown as HTML. Headings are the panel's small captions; raw HTML never passes. */
export function md(text: string): string {
  const out: string[] = []
  let para: string[] = []
  let list: { kind: 'ol' | 'ul'; items: { n: string; text: string }[] } | null = null
  let code: string[] | null = null
  const flush = () => {
    if (para.length) out.push(`<p class="hh-ask">${inline(para.join(' '))}</p>`)
    para = []
    if (list) {
      out.push(
        list.kind === 'ol'
          ? `<ol class="hh-steps">${list.items
              .map((i) => `<li class="hh-step"><span class="hh-num">${esc(i.n)}</span><span class="hh-step-x">${inline(i.text)}</span></li>`)
              .join('')}</ol>`
          : `<ul class="hh-find">${list.items.map((i) => `<li>${inline(i.text)}</li>`).join('')}</ul>`,
      )
      list = null
    }
  }
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    if (code) {
      if (/^\s*```/.test(raw)) {
        out.push(`<pre class="hh-pre">${esc(code.join('\n'))}</pre>`)
        code = null
      } else code.push(raw)
      continue
    }
    const line = raw.trim()
    if (/^```/.test(line)) {
      flush()
      code = []
      continue
    }
    if (!line) {
      flush()
      continue
    }
    const h = /^#{1,6}\s+(.*)$/.exec(line)
    if (h) {
      flush()
      out.push(`<h3 class="hh-h4">${inline(h[1])}</h3>`)
      continue
    }
    const ol = /^(\d+)[.)]\s+(.*)$/.exec(line)
    const ul = /^[-*]\s+(.*)$/.exec(line)
    if (ol || ul) {
      const kind = ol ? 'ol' : 'ul'
      if (para.length || (list && list.kind !== kind)) flush()
      list ??= { kind, items: [] }
      list.items.push({ n: ol ? ol[1] : '', text: ol ? ol[2] : (ul?.[1] ?? '') })
      continue
    }
    // A line under a list item belongs to it.
    if (list && /^\s{2,}\S/.test(raw)) {
      list.items[list.items.length - 1].text += ` ${line}`
      continue
    }
    if (list) flush()
    para.push(line.replace(/^>\s?/, ''))
  }
  if (code) out.push(`<pre class="hh-pre">${esc(code.join('\n'))}</pre>`)
  flush()
  return out.join('')
}
