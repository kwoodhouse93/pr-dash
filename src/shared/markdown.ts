export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  /** An HTML `<img>`. `darkSrc` comes from a `<picture>` that offers one for dark themes. */
  | {
      type: 'image'
      src: string
      darkSrc?: string
      alt: string
      width?: number
      height?: number /** It is a file, not an address, so only a page that can get at it can draw it. */
      local?: true
    }
  | { type: 'tag'; tag: 'sub' | 'sup' | 'kbd' | 'del'; children: Inline[] }
  /** The box at the start of a task list item, `- [ ]` or `- [x]`. */
  | { type: 'check'; checked: boolean }
  | { type: 'break' }
  | { type: 'comment'; text: string }

export type Alert = 'note' | 'tip' | 'important' | 'warning' | 'caution'

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'list'; ordered: boolean; start?: number; items: Inline[][] }
  /** `alert` is set for GitHub's `> [!NOTE]` and its kin. */
  | { type: 'quote'; alert?: Alert; children: Block[] }
  | { type: 'code'; text: string }
  | { type: 'table'; header: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' }
  /** A video uploaded to GitHub, its link alone on a line, which GitHub shows as a player. */
  | { type: 'video'; src: string }
  | { type: 'details'; open: boolean; summary: Inline[]; children: Block[] }
  /** An HTML comment, `<!-- like this -->`, which GitHub does not show. */
  | { type: 'comment'; text: string }

/** Where GitHub keeps a file dropped into a comment: `user-attachments/assets/<id>`, or the older `<owner>/<repo>/assets/<n>/<id>`. */
export const GITHUB_ATTACHMENT =
  /^https:\/\/github\.com\/(?:user-attachments|[\w.-]+\/[\w.-]+)\/assets\/(?:\d+\/)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const DETAILS_SLOT = /^\uE000details:(\d+)$/
const DETAILS_OPEN = /^[ \t]*<details(\s[^>]*)?>/i
const COMMENT_OPEN = /^ {0,3}<!--/
/** A link reference definition, `[label]: url "title"`, such as the `[vc]: #…` Vercel opens its comments with. GitHub doesn't show these. */
const LINK_DEFINITION = /^ {0,3}\[[^\]^][^\]]*\]:[ \t]*(?:<[^<>]*>|\S+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/

export function parseMarkdown(source: string): Block[] {
  return parseMarkdownAt(source, 0)
}

function parseMarkdownAt(source: string, depth: number): Block[] {
  const normalized = source.replace(/\r\n?/g, '\n')
  if (depth > 8) return parseBlocks(liftHtmlBlocks(stripLooseDetailsTags(normalized)), [], depth)
  const { text, slots } = liftDetails(normalized, depth)
  return parseBlocks(liftHtmlBlocks(text), slots, depth)
}

function parseBlocks(source: string, slots: Block[], depth: number): Block[] {
  const lines = source.split('\n')
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const slot = DETAILS_SLOT.exec(line.trim())
    if (slot) {
      const block = slots[Number(slot[1])]
      if (block) blocks.push(block)
      index += 1
      continue
    }
    if (line.trim() === '') {
      index += 1
      continue
    }
    if (COMMENT_OPEN.test(line)) {
      const taken = takeComment(lines, index)
      blocks.push({ type: 'comment', text: taken.text })
      index = taken.next
      if (taken.after) {
        index -= 1
        lines[index] = taken.after
      }
      continue
    }
    if (line.startsWith('```')) {
      const body: string[] = []
      index += 1
      while (index < lines.length && !(lines[index] ?? '').startsWith('```')) {
        body.push(lines[index] ?? '')
        index += 1
      }
      if (index < lines.length) index += 1
      blocks.push({ type: 'code', text: body.join('\n') })
      continue
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
    if (heading) {
      const level = Math.min(heading[1]!.length, 3) as 1 | 2 | 3
      blocks.push({ type: 'heading', level, children: parseInlines(heading[2] ?? '') })
      index += 1
      continue
    }
    if (isRule(line)) {
      blocks.push({ type: 'rule' })
      index += 1
      continue
    }
    if (isTableStart(lines, index)) {
      const header = splitRow(line)
      index += 2
      const rows: string[][] = []
      while (index < lines.length && isTableRow(lines[index] ?? '')) {
        rows.push(splitRow(lines[index] ?? ''))
        index += 1
      }
      blocks.push({
        type: 'table',
        header: header.map((cell) => parseInlines(cell)),
        rows: rows.map((row) => row.map((cell) => parseInlines(cell))),
      })
      continue
    }
    const item = listItem(line)
    if (item) {
      const ordered = item.ordered
      const items: Inline[][] = []
      while (index < lines.length) {
        const next = listItem(lines[index] ?? '')
        if (!next || next.ordered !== ordered) break
        let text = next.text
        index += 1
        while (index < lines.length && isListContinuation(lines[index] ?? '')) {
          text += ` ${(lines[index] ?? '').trim()}`
          index += 1
        }
        items.push(taskItem(text))
      }
      blocks.push(ordered && item.start !== 1 ? { type: 'list', ordered, start: item.start, items } : { type: 'list', ordered, items })
      continue
    }
    if (line.startsWith('>')) {
      const parts: string[] = []
      while (index < lines.length && (lines[index] ?? '').startsWith('>')) {
        parts.push((lines[index] ?? '').replace(/^>\s?/, ''))
        index += 1
      }
      const alert = /^\[!(note|tip|important|warning|caution)\]\s*$/i.exec(parts[0]?.trim() ?? '')
      if (alert) parts.shift()
      const children = parseMarkdownAt(parts.join('\n'), depth + 1)
      blocks.push(alert ? { type: 'quote', alert: alert[1]!.toLowerCase() as Alert, children } : { type: 'quote', children })
      continue
    }
    // As in CommonMark, a definition can start a paragraph but not interrupt one.
    if (LINK_DEFINITION.test(line)) {
      index += 1
      continue
    }
    const parts: string[] = []
    while (index < lines.length && !startsBlock(lines, index)) {
      parts.push(lines[index] ?? '')
      index += 1
    }
    // GitHub puts an image in a comment as an <img>, so an attachment's bare link on a line of its own is a video.
    const alone = parts.length === 1 ? (parts[0] ?? '').trim() : ''
    if (GITHUB_ATTACHMENT.test(alone)) {
      blocks.push({ type: 'video', src: alone })
      continue
    }
    const children = parseInlines(joinParagraph(parts))
    if (children.length) blocks.push({ type: 'paragraph', children })
  }
  return blocks
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? ''
  if (line.trim() === '') return true
  if (DETAILS_SLOT.test(line.trim()) || COMMENT_OPEN.test(line)) return true
  if (line.startsWith('```') || line.startsWith('>')) return true
  if (/^(#{1,6})\s+/.test(line) || isRule(line) || listItem(line) || isTableStart(lines, index)) return true
  return false
}

function liftDetails(source: string, depth: number): { text: string; slots: Block[] } {
  const slots: Block[] = []
  const lines = source.split('\n')
  const out: string[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.startsWith('```')) {
      out.push(line)
      index += 1
      while (index < lines.length && !(lines[index] ?? '').startsWith('```')) {
        out.push(lines[index] ?? '')
        index += 1
      }
      if (index < lines.length) {
        out.push(lines[index] ?? '')
        index += 1
      }
      continue
    }
    if (COMMENT_OPEN.test(line)) {
      const { text, next, after } = takeComment(lines, index)
      if (after) {
        // Text after the comment closes, such as CodeRabbit's `<!-- … --><details>`, is read as a line of its own.
        out.push(...lines.slice(index, next - 1), text.split('\n').at(-1) ?? '')
        index = next - 1
        lines[index] = after
      } else {
        out.push(...lines.slice(index, next))
        index = next
      }
      continue
    }
    if (DETAILS_OPEN.test(line)) {
      const rest = lines.slice(index).join('\n')
      const taken = consumeDetails(rest)
      if (taken) {
        const { summary, body } = splitSummary(taken.inner)
        slots.push({
          type: 'details',
          open: taken.open,
          summary: summaryInlines(summary),
          children: parseMarkdownAt(body.trim(), depth + 1),
        })
        out.push(`\uE000details:${slots.length - 1}`)
        const parts = rest.slice(0, taken.length).split('\n')
        const lastIndex = index + parts.length - 1
        const after = (lines[lastIndex] ?? '').slice((parts.at(-1) ?? '').length)
        if (after.trim()) {
          lines[lastIndex] = after.trimStart()
          index = lastIndex
        } else {
          index = lastIndex + 1
        }
        continue
      }
    }
    out.push(stripLooseDetailsTags(line))
    index += 1
  }
  return { text: out.join('\n'), slots }
}

/**
 * Reads the comment that opens at `lines[start]`. As on GitHub, one left open runs to the end, and any text after
 * the close on its last line is given back to be read as its own line.
 */
function takeComment(lines: string[], start: number): { text: string; next: number; after: string } {
  const opening = (lines[start] ?? '').trimStart()
  for (let index = start; index < lines.length; index += 1) {
    const line = index === start ? opening : (lines[index] ?? '')
    const close = line.indexOf('-->', index === start ? 4 : 0)
    if (close < 0) continue
    const body = [...lines.slice(start, index).map((part, at) => (at === 0 ? opening : part)), line.slice(0, close + 3)]
    return { text: body.join('\n'), next: index + 1, after: line.slice(close + 3).trim() }
  }
  return { text: [opening, ...lines.slice(start + 1)].join('\n').trimEnd(), next: lines.length, after: '' }
}

function consumeDetails(text: string): { open: boolean; inner: string; length: number } | null {
  const openMatch = DETAILS_OPEN.exec(text)
  if (!openMatch) return null
  const open = /(?:^|\s)open(?:\s|=|$)/i.test(openMatch[1] ?? '')
  let index = openMatch[0].length
  let depth = 1
  while (index < text.length) {
    if (atFence(text, index)) {
      const next = skipFence(text, index)
      if (next < 0) return null
      index = next
      continue
    }
    const tag = /^<\/?details(?:\s[^>]*)?>/i.exec(text.slice(index))
    if (tag) {
      depth += tag[0][1] === '/' ? -1 : 1
      index += tag[0].length
      if (depth === 0) return { open, inner: text.slice(openMatch[0].length, index - tag[0].length), length: index }
      continue
    }
    index += 1
  }
  return null
}

function atFence(text: string, index: number): boolean {
  return text.startsWith('```', index) && (index === 0 || text[index - 1] === '\n')
}

function skipFence(text: string, start: number): number {
  const openEnd = text.indexOf('\n', start)
  if (openEnd < 0) return -1
  let index = openEnd + 1
  while (index < text.length) {
    if (text.startsWith('```', index)) {
      const end = text.indexOf('\n', index)
      return end < 0 ? text.length : end + 1
    }
    const next = text.indexOf('\n', index)
    if (next < 0) return -1
    index = next + 1
  }
  return -1
}

function splitSummary(inner: string): { summary: string; body: string } {
  const match = /<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i.exec(inner)
  if (!match) return { summary: '', body: inner }
  const body = `${inner.slice(0, match.index)}${inner.slice(match.index + match[0].length)}`
  return { summary: match[1] ?? '', body }
}

function summaryInlines(summary: string): Inline[] {
  const inlines = parseInlines(summary.replace(/\s+/g, ' ').trim())
  return hasContent(inlines) ? inlines : [{ type: 'text', text: 'Details' }]
}

function hasContent(nodes: Inline[]): boolean {
  return nodes.some((node) => {
    if (node.type === 'text') return node.text.trim() !== ''
    if (node.type === 'break' || node.type === 'comment') return false
    if ('children' in node) return hasContent(node.children)
    return true
  })
}

const BLOCK_TAG = /^<(\/?)(div|p|dl|dd|dt|ol|ul|li|h[1-6]|center)(?:\s[^<>]*)?>/i

/**
 * Turns the HTML that lays out blocks, such as CodeRabbit's `<dl><dd><ol><li><div>`, into the markdown it stands for:
 * a list item for each `<li>`, a heading for `<h3>`, and a paragraph for each `<div>` or `<p>`. Lines without such tags,
 * fenced code and HTML comments are left as they are.
 */
function liftHtmlBlocks(source: string): string {
  const lines = source.split('\n')
  const out: string[] = []
  const lists: { ordered: boolean; count: number }[] = []
  let prefix = ''
  let current = ''
  const flush = () => {
    if (!current.trim()) return
    out.push(prefix + current.trim())
    prefix = ''
    current = ''
  }
  const gap = () => {
    flush()
    if (out.length && out.at(-1) !== '') out.push('')
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.startsWith('```')) {
      const end = lines.findIndex((next, at) => at > index && next.startsWith('```'))
      const stop = end < 0 ? lines.length : end + 1
      out.push(...lines.slice(index, stop))
      index = stop
      continue
    }
    if (COMMENT_OPEN.test(line)) {
      const { next } = takeComment(lines, index)
      out.push(...lines.slice(index, next))
      index = next
      continue
    }
    index += 1
    if (line.trimStart().startsWith('|') || !/<\/?(?:div|p|dl|dd|dt|ol|ul|li|h[1-6]|center)\b/i.test(line)) {
      if (/^\s*<br\s*\/?>\s*$/i.test(line)) out.push('')
      else if (prefix && line.trim()) {
        out.push(prefix + line.trim())
        prefix = ''
      } else out.push(line)
      continue
    }
    let at = 0
    while (at < line.length) {
      const skip = inlineSpanEnd(line, at)
      if (skip > at) {
        current += line.slice(at, skip)
        at = skip
        continue
      }
      const tag = BLOCK_TAG.exec(line.slice(at))
      if (!tag) {
        current += line[at]
        at += 1
        continue
      }
      at += tag[0].length
      const closing = tag[1] === '/'
      const name = (tag[2] ?? '').toLowerCase()
      if (name === 'ol' || name === 'ul') {
        gap()
        if (closing) lists.pop()
        else lists.push({ ordered: name === 'ol', count: 0 })
      } else if (name === 'li') {
        flush()
        // An empty item or heading, such as Graphite's `<h2></h2>`, leaves nothing to put its marker on.
        prefix = ''
        if (!closing) {
          const list = lists.at(-1)
          if (list) list.count += 1
          prefix = list?.ordered ? `${list.count}. ` : '- '
        }
      } else if (/^h[1-6]$/.test(name)) {
        gap()
        prefix = closing ? '' : `${'#'.repeat(Math.min(Number(name[1]), 3))} `
      } else {
        gap()
      }
    }
    flush()
  }
  return out.join('\n')
}

/** Where a code span or HTML comment that starts at `at` ends, so tags inside it are left alone; `at` if none does. */
function inlineSpanEnd(line: string, at: number): number {
  if (line.startsWith('<!--', at)) {
    const end = line.indexOf('-->', at + 4)
    return end < 0 ? line.length : end + 3
  }
  if (line[at] === '`') {
    const run = /^`+/.exec(line.slice(at))?.[0] ?? '`'
    const end = line.indexOf(run, at + run.length)
    return end < 0 ? at + run.length : end + run.length
  }
  return at
}

function stripLooseDetailsTags(value: string): string {
  return value.replace(/<\/?details(?:\s[^>]*)?>/gi, '').replace(/<\/?summary(?:\s[^>]*)?>/gi, '')
}

function isRule(line: string): boolean {
  return /^([-*_])\1{2,}$/.test(line.trim())
}

function listItem(line: string): { ordered: boolean; start: number; text: string } | null {
  const bullet = /^[-*+]\s+(.+)$/.exec(line)
  if (bullet) return { ordered: false, start: 1, text: bullet[1] ?? '' }
  const numbered = /^(\d{1,9})[.)]\s+(.+)$/.exec(line)
  if (numbered) return { ordered: true, start: Number(numbered[1]), text: numbered[2] ?? '' }
  return null
}

function taskItem(text: string): Inline[] {
  const task = /^\[([ xX])\]\s+/.exec(text)
  if (!task) return parseInlines(text)
  return [{ type: 'check', checked: task[1] !== ' ' }, ...parseInlines(text.slice(task[0].length))]
}

function isListContinuation(line: string): boolean {
  return /^\s{2,}\S/.test(line) && !listItem(line) && !line.trimStart().startsWith('```')
}

function isTableRow(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 1
}

function isDividerRow(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('-')) return false
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(trimmed)
}

function isTableStart(lines: string[], index: number): boolean {
  return isTableRow(lines[index] ?? '') && isDividerRow(lines[index + 1] ?? '')
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

function joinParagraph(lines: string[]): string {
  return lines
    .map((line, index) => {
      const trimmed = line.trim()
      if (index < lines.length - 1 && / {2}$/.test(line)) return `${trimmed}\n`
      return trimmed
    })
    .join(' ')
    .replace(/ \n /g, '\n')
    .trim()
}

export function parseInlines(source: string): Inline[] {
  const out: Inline[] = []
  let text = ''
  let index = 0
  const flush = () => {
    if (!text) return
    out.push({ type: 'text', text: decodeEntities(text) })
    text = ''
  }
  while (index < source.length) {
    if (source[index] === '\n') {
      flush()
      out.push({ type: 'break' })
      index += 1
      continue
    }
    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4)
      if (end >= 0) {
        flush()
        out.push({ type: 'comment', text: source.slice(index, end + 3) })
        index = end + 3
        continue
      }
    }
    if (source[index] === '<') {
      const autolink = /^<(https?:\/\/[^\s<>]+)>/.exec(source.slice(index))
      if (autolink && safeHref(autolink[1] ?? '')) {
        flush()
        out.push({ type: 'link', href: autolink[1]!, children: [{ type: 'text', text: autolink[1]! }] })
        index += autolink[0].length
        continue
      }
      const html = parseHtml(source, index)
      if (html) {
        flush()
        out.push(...html.nodes)
        index = html.next
        continue
      }
    }
    if (source[index] === '`') {
      const end = source.indexOf('`', index + 1)
      if (end > index + 1) {
        flush()
        out.push({ type: 'code', text: source.slice(index + 1, end) })
        index = end + 1
        continue
      }
    }
    if (source.startsWith('**', index) || (source.startsWith('__', index) && opensUnderscore(source, index, 2))) {
      const marker = source.slice(index, index + 2)
      const end = marker === '__' ? closingUnderscore(source, index + 2, 2) : source.indexOf(marker, index + 2)
      if (end > index + 2) {
        flush()
        out.push({ type: 'strong', children: parseInlines(source.slice(index + 2, end)) })
        index = end + 2
        continue
      }
    }
    if (source[index] === '*' && source[index + 1] !== '*' && canEmphasize(source, index)) {
      const end = source.indexOf('*', index + 1)
      if (end > index + 1 && source[end - 1] !== ' ') {
        flush()
        out.push({ type: 'em', children: parseInlines(source.slice(index + 1, end)) })
        index = end + 1
        continue
      }
    }
    if (source[index] === '_' && source[index + 1] !== '_' && opensUnderscore(source, index, 1)) {
      const end = closingUnderscore(source, index + 1, 1)
      if (end > index + 1) {
        flush()
        out.push({ type: 'em', children: parseInlines(source.slice(index + 1, end)) })
        index = end + 1
        continue
      }
    }
    if (source.startsWith('![', index)) {
      const parsed = parseImage(source, index)
      if (parsed) {
        flush()
        if (parsed.image) out.push(parsed.image)
        index = parsed.next
        continue
      }
    }
    if (source[index] === '[') {
      const parsed = parseLink(source, index)
      if (parsed) {
        flush()
        out.push(parsed.link)
        index = parsed.next
        continue
      }
    }
    const url = /^https?:\/\/[^\s<>)]+/.exec(source.slice(index))
    if (url && (index === 0 || /\s/.test(source[index - 1] ?? ''))) {
      const href = url[0].replace(/[.,;:!?]+$/, '')
      if (safeHref(href)) {
        flush()
        out.push({ type: 'link', href, children: [{ type: 'text', text: href }] })
        index += href.length
        continue
      }
    }
    text += source[index]
    index += 1
  }
  flush()
  return out
}

/** As in GitHub's markdown, `_` only emphasises at the edge of a word, so `snake_case_name` stays as it is. */
function opensUnderscore(source: string, index: number, size: number): boolean {
  const next = source[index + size]
  if (!next || /\s/.test(next)) return false
  return index === 0 || !/[\p{L}\p{N}_]/u.test(source[index - 1] ?? '')
}

function closingUnderscore(source: string, from: number, size: number): number {
  const marker = '_'.repeat(size)
  for (let end = source.indexOf(marker, from); end >= 0; end = source.indexOf(marker, end + 1)) {
    if (end === from) continue
    const after = source[end + size]
    if (/\s/.test(source[end - 1] ?? '') || (after && /[\p{L}\p{N}_]/u.test(after))) continue
    return end
  }
  return -1
}

const INLINE_TAGS = new Set([
  'a',
  'code',
  'tt',
  'strong',
  'b',
  'em',
  'i',
  'sub',
  'sup',
  'kbd',
  'del',
  's',
  'strike',
  'span',
  'small',
  'u',
  'ins',
  'mark',
  'font',
  'picture',
])
/** Tags with nothing inside that are left out, and block tags that reach a line of text, as in a table cell. */
const DROPPED_TAGS = new Set(['source', 'wbr', 'div', 'p', 'dl', 'dd', 'dt', 'ol', 'ul', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'center', 'hr'])
const HTML_TAG = /^<(\/?)([a-zA-Z][\w-]*)((?:\s+[^<>]*?)?)\s*(\/?)>/

/**
 * Reads the HTML tag at `index`, with what it wraps, as GitHub would draw it. Tags it does not know are left as text,
 * so `Array<string>` reads as written, except made-up ones with `_` or `-` in the name, such as CodeRabbit's
 * `<guideline_group>`, which GitHub drops and so does this.
 */
function parseHtml(source: string, index: number): { nodes: Inline[]; next: number } | null {
  const tag = HTML_TAG.exec(source.slice(index))
  if (!tag) return null
  const name = (tag[2] ?? '').toLowerCase()
  const after = index + tag[0].length
  if (name === 'br') return { nodes: [{ type: 'break' }], next: after }
  if (name === 'img') {
    const image = imageFrom(attributes(tag[3] ?? ''))
    return { nodes: image ? [image] : [], next: after }
  }
  if (DROPPED_TAGS.has(name)) return { nodes: [], next: after }
  if (/[_-]/.test(name)) return { nodes: [], next: after }
  if (!INLINE_TAGS.has(name)) return null
  if (tag[1] === '/' || tag[4] === '/') return { nodes: [], next: after }
  const close = closingTag(source, after, name)
  if (!close) return { nodes: [], next: after }
  const inner = source.slice(after, close.start)
  const next = close.end
  switch (name) {
    case 'a': {
      const href = decodeEntities(attributes(tag[3] ?? '').href ?? '')
      const children = parseInlines(inner)
      return { nodes: href && safeHref(href) ? [{ type: 'link', href, children }] : children, next }
    }
    case 'code':
    case 'tt':
      return { nodes: [{ type: 'code', text: decodeEntities(inner.replace(/<[^<>]+>/g, '')) }], next }
    case 'strong':
    case 'b':
      return { nodes: [{ type: 'strong', children: parseInlines(inner) }], next }
    case 'em':
    case 'i':
      return { nodes: [{ type: 'em', children: parseInlines(inner) }], next }
    case 'sub':
    case 'sup':
    case 'kbd':
      return { nodes: [{ type: 'tag', tag: name, children: parseInlines(inner) }], next }
    case 'del':
    case 's':
    case 'strike':
      return { nodes: [{ type: 'tag', tag: 'del', children: parseInlines(inner) }], next }
    case 'picture':
      return { nodes: pictureImage(inner), next }
    default:
      return { nodes: parseInlines(inner), next }
  }
}

function closingTag(source: string, from: number, name: string): { start: number; end: number } | null {
  const pattern = new RegExp(`<(/?)${name}(?:\\s[^<>]*)?>`, 'gi')
  pattern.lastIndex = from
  let depth = 1
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    depth += match[1] ? -1 : 1
    if (depth === 0) return { start: match.index, end: match.index + match[0].length }
  }
  return null
}

function attributes(source: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const match of source.matchAll(/([a-zA-Z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    out[(match[1] ?? '').toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? ''
  }
  return out
}

function imageFrom(attrs: Record<string, string>, darkSrc?: string): Inline | null {
  const src = decodeEntities(attrs.src ?? '')
  const alt = decodeEntities(attrs.alt ?? '')
  if (isLocalImage(src)) return { type: 'image', src, alt, local: true }
  if (!isImageSource(src)) return alt ? { type: 'text', text: alt } : null
  // Sizes are pixels, written `16` or `16px`, as Graphite does. A percentage is left to the stylesheet.
  const size = (value: string | undefined) => {
    const pixels = /^\s*(\d+)(?:px)?\s*$/i.exec(value ?? '')
    return pixels ? Number(pixels[1]) : undefined
  }
  const width = size(attrs.width)
  const height = size(attrs.height)
  return {
    type: 'image',
    src,
    ...(darkSrc && isImageSource(darkSrc) ? { darkSrc } : {}),
    alt,
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
  }
}

/** A `<picture>` is drawn as its `<img>`, with the source it offers for a dark colour scheme, if any. */
function pictureImage(inner: string): Inline[] {
  let darkSrc: string | undefined
  let image: Record<string, string> | null = null
  for (const match of inner.matchAll(/<(source|img)\b([^<>]*)>/gi)) {
    const attrs = attributes(match[2] ?? '')
    if ((match[1] ?? '').toLowerCase() === 'img') image ??= attrs
    else if (/prefers-color-scheme:\s*dark/i.test(attrs.media ?? '')) darkSrc ??= decodeEntities((attrs.srcset ?? '').trim().split(/\s+/)[0] ?? '')
  }
  const node = image ? imageFrom(image, darkSrc) : null
  return node ? [node] : []
}

/** How T3 Code writes an image attached to a message, before the image's id. */
export const T3_IMAGE = 't3-context://v1/image/'

const isLocalImage = (src: string) => src.startsWith(T3_IMAGE) || /^\/[^/].*\.(png|jpe?g|gif|webp)$/i.test(src)

function isImageSource(src: string): boolean {
  try {
    return new URL(src).protocol === 'https:'
  } catch {
    return false
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  middot: '·',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rarr: '→',
  larr: '←',
  times: '×',
  copy: '©',
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[name.toLowerCase()] ?? whole
  })
}

function canEmphasize(source: string, index: number): boolean {
  const next = source[index + 1]
  if (!next || next === ' ' || next === '*') return false
  if (index === 0) return true
  return /[\s([{"']/.test(source[index - 1] ?? '')
}

/** A `[label](target)`. The label may hold brackets of its own, as a linked badge `[![alt](src)](href)` does. */
function linkParts(source: string, open: number): { label: string; target: string; next: number } | null {
  let depth = 0
  let labelEnd = -1
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === '[') depth += 1
    else if (source[at] === ']' && --depth === 0) {
      labelEnd = at
      break
    }
  }
  if (labelEnd < 0 || source[labelEnd + 1] !== '(') return null
  const targetEnd = source.indexOf(')', labelEnd + 2)
  if (targetEnd < 0) return null
  // A title after the target, as in `(url "title")`, is dropped.
  const raw = source.slice(labelEnd + 2, targetEnd).trim()
  const target = /^<([^<>]*)>/.exec(raw)?.[1] ?? raw.split(/\s+/)[0] ?? ''
  return { label: source.slice(open + 1, labelEnd), target, next: targetEnd + 1 }
}

function parseLink(source: string, index: number): { link: Inline; next: number } | null {
  const parts = linkParts(source, index)
  if (!parts || !safeHref(parts.target)) return null
  return { link: { type: 'link', href: parts.target, children: parseInlines(parts.label) }, next: parts.next }
}

/** A `![alt](src)`, such as Codex's priority badges. One that isn't served over https is drawn as its alt text. */
function parseImage(source: string, index: number): { image: Inline | null; next: number } | null {
  const parts = linkParts(source, index + 1)
  if (!parts) return null
  return { image: imageFrom({ src: parts.target, alt: parts.label }), next: parts.next }
}

function safeHref(href: string): boolean {
  if (href.startsWith('/') || href.startsWith('#')) return true
  try {
    const url = new URL(href)
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:'
  } catch {
    return false
  }
}
