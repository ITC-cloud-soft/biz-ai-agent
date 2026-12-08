// Word (.docx) and Excel (.xlsx) files as knowledge Markdown — no dependency: both are zip archives of XML, read with node:zlib.
//
//   officeToMarkdown(buffer, 'policy.docx') -> { text, kind: 'docx' | 'xlsx', stats }      throws OfficeError (400)
//
// docx: paragraphs in order; a paragraph whose style is "heading 1" / "Title" becomes "## …", "heading 2" and deeper "### …"
//       (the knowledge format: ## and ### start a section); tables become lines "a | b | c". Text only — images, comments,
//       tracked changes, headers and footers are left out.
// xlsx: every sheet becomes a section "## <sheet name>"; each row a line "a | b | c" (the first row as it is: usually the header).
//       Formulas are read as their cached values (what Excel last showed). Hidden sheets are left out.
// Limits (a file is untrusted input): the archive at most MAX_FILE_BYTES, its entries at most MAX_UNZIPPED_BYTES together, at most
// MAX_ROWS rows per sheet and MAX_COLUMNS columns. The result then goes through the same checks as a pasted text (personal data,
// sections, size).
import { inflateRawSync } from 'node:zlib'

export const MAX_FILE_BYTES = 5 * 1024 * 1024
export const MAX_UNZIPPED_BYTES = 40 * 1024 * 1024
export const MAX_ENTRIES = 5000
export const MAX_ROWS = 2000
export const MAX_COLUMNS = 50

export class OfficeError extends Error {
  constructor(code, message = code) { super(message); this.code = code; this.status = 400 }
}

// ── zip ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The entries of a zip archive: Map(name → () => Buffer), each read and inflated on demand (sizes bounded). */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new OfficeError('invalid_file', 'not a zip archive')
  if (buf.length > MAX_FILE_BYTES) throw new OfficeError('file_too_large', `the file is over ${MAX_FILE_BYTES / 1024 / 1024} MB`)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new OfficeError('invalid_file', 'not a zip archive')
  const count = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  if (count > MAX_ENTRIES) throw new OfficeError('invalid_file', 'too many entries')
  const entries = new Map()
  let total = 0
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw new OfficeError('invalid_file', 'a broken zip directory')
    const method = buf.readUInt16LE(at + 10)
    const csize = buf.readUInt32LE(at + 20)
    const usize = buf.readUInt32LE(at + 24)
    const nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30)
    const commentLen = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen)
    at += 46 + nameLen + extraLen + commentLen
    total += usize
    if (total > MAX_UNZIPPED_BYTES) throw new OfficeError('file_too_large', 'the archive unpacks to too much data')
    entries.set(name, () => {
      if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new OfficeError('invalid_file', 'a broken zip entry')
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + csize)
      if (method === 0) return data
      if (method !== 8) throw new OfficeError('invalid_file', `unsupported compression (${method})`)
      try { return inflateRawSync(data, { maxOutputLength: Math.max(usize, 1) }) } catch { throw new OfficeError('invalid_file', `${name} cannot be unpacked`) }
    })
  }
  return entries
}

// ── XML (only what these two formats need: elements, attributes, text) ─────────────────────────────────────────────────────
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export const xmlText = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '' }
  return ENTITIES[e.toLowerCase()] ?? m
})
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? xmlText(m[1]) : null }
const entry = (zip, name) => { const read = zip.get(name); return read ? read().toString('utf8') : null }

// ── docx ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The text of a run list: <w:t>, tabs and breaks. */
const runsText = (xml) => {
  let out = ''
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) out += m[1] !== undefined ? xmlText(m[1]) : m[0].startsWith('<w:tab') ? '\t' : '\n'
  return out
}
function docxToMarkdown(zip) {
  const doc = entry(zip, 'word/document.xml')
  if (!doc) throw new OfficeError('invalid_file', 'not a Word document (word/document.xml is missing)')
  // style IDs → names ("1" → "heading 1" in a Japanese Word, "Heading1" → "heading 1" in an English one)
  const levels = new Map()
  const styles = entry(zip, 'word/styles.xml') ?? ''
  for (const m of styles.matchAll(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g)) {
    const id = attr(m[0].slice(0, m[0].indexOf('>') + 1), 'w:styleId')
    const name = /<w:name w:val="([^"]*)"/.exec(m[0])?.[1]?.toLowerCase() ?? ''
    const h = /^heading (\d)$/.exec(name)
    if (id && (h || name === 'title')) levels.set(id, name === 'title' ? 1 : Number(h[1]))
  }
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(doc)?.[1] ?? ''
  const lines = []
  let headings = 0
  // paragraphs and tables, in document order (a table's own paragraphs are read as its cells)
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*\/>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)) {
    const block = m[0]
    if (block.startsWith('<w:tbl>')) {
      for (const row of block.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
        const cells = [...row[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)].slice(0, MAX_COLUMNS).map((c) => runsText(c[1]).replace(/\s+/g, ' ').trim())
        if (cells.some(Boolean)) lines.push(cells.join(' | '))
      }
      lines.push('')
      continue
    }
    const text = runsText(block).replace(/[ \t]+\n/g, '\n').trim()
    if (!text) { if (lines.at(-1) !== '') lines.push(''); continue }
    const style = /<w:pStyle w:val="([^"]*)"/.exec(block)?.[1]
    const level = style ? levels.get(style) : undefined
    if (level) {
      headings++
      lines.push('', `${level <= 1 ? '##' : '###'} ${text.replace(/\s+/g, ' ')}`, '')
    } else {
      lines.push(text, '')
    }
  }
  return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), stats: { headings } }
}

// ── xlsx ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const colIndex = (ref) => { let n = 0; for (const ch of String(ref).replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1 }
function xlsxToMarkdown(zip) {
  const book = entry(zip, 'xl/workbook.xml')
  if (!book) throw new OfficeError('invalid_file', 'not an Excel workbook (xl/workbook.xml is missing)')
  const rels = new Map()
  for (const m of (entry(zip, 'xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\b[^>]*>/g)) rels.set(attr(m[0], 'Id'), attr(m[0], 'Target'))
  const shared = []
  for (const m of (entry(zip, 'xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push([...m[1].matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => xmlText(t[1])).join(''))
  const sections = []
  let rowsRead = 0
  for (const s of book.matchAll(/<sheet\b[^>]*\/?>/g)) {
    if (attr(s[0], 'state') && attr(s[0], 'state') !== 'visible') continue
    const name = attr(s[0], 'name') ?? 'Sheet'
    let target = rels.get(attr(s[0], 'r:id')) ?? ''
    target = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
    const xml = entry(zip, target)
    if (!xml) continue
    const lines = []
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (lines.length >= MAX_ROWS) break
      const cells = []
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = `<c${c[1]}>`
        const i = colIndex(attr(tag, 'r') ?? String.fromCharCode(65 + cells.length))
        if (i < 0 || i >= MAX_COLUMNS) continue
        const t = attr(tag, 't')
        const inner = c[2] ?? ''
        const v = /<v>([^<]*)<\/v>/.exec(inner)?.[1]
        let value = ''
        if (t === 's') value = shared[Number(v)] ?? ''
        else if (t === 'inlineStr') value = [...inner.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((x) => xmlText(x[1])).join('')
        else if (t === 'b') value = v === '1' ? 'TRUE' : 'FALSE'
        else value = v !== undefined ? xmlText(v) : ''
        cells[i] = value.replace(/\s+/g, ' ').trim()
      }
      const row = Array.from(cells, (x) => x ?? '')
      while (row.length && !row.at(-1)) row.pop()
      if (row.some(Boolean)) lines.push(row.join(' | '))
    }
    rowsRead += lines.length
    if (lines.length) sections.push(`## ${name.replace(/\s+/g, ' ').trim()}\n\n${lines.join('\n')}`)
  }
  return { text: sections.join('\n\n'), stats: { sheets: sections.length, rows: rowsRead } }
}

/** A .docx or .xlsx file as knowledge Markdown. */
export function officeToMarkdown(buf, fileName = '') {
  const ext = String(fileName).toLowerCase().split('.').pop()
  if (!['docx', 'xlsx'].includes(ext)) throw new OfficeError('unsupported_file', 'only .docx and .xlsx (or paste the text)')
  const zip = readZip(buf)
  const out = ext === 'docx' ? docxToMarkdown(zip) : xlsxToMarkdown(zip)
  if (!out.text.trim()) throw new OfficeError('text_required', 'the file has no text')
  return { ...out, kind: ext }
}
