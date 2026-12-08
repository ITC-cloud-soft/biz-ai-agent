// Word and Excel files as knowledge Markdown (office.mjs): archives built here, in memory — no sample files, no dependency.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zip } from './zip.mjs'
import { MAX_ROWS, OfficeError, officeToMarkdown, readZip, xmlText } from '../src/office.mjs'

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
// a paragraph: text, where <w:tab/> and <w:br/> stand between the text pieces of the run (as Word writes them)
const p = (text, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r>${text.split(/(<w:(?:tab|br)\/>)/).map((x) => (x.startsWith('<w:') ? x : x && `<w:t xml:space="preserve">${x}</w:t>`)).join('')}</w:r></w:p>`
// a Japanese Word names its heading styles by number ("1" = heading 1); an English one "Heading1"
const STYLES = `<w:styles ${W}><w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style></w:styles>`
const DOCX = zip({
  '[Content_Types].xml': '<Types/>',
  'word/styles.xml': STYLES,
  'word/document.xml': `<w:document ${W}><w:body>${p('Travel rules', 'Title')}${p('Rules for business trips (fictional).')}${p('予約', '1')}${p('Book trains &amp; hotels at least 3 days ahead.<w:tab/>Ask the desk.')}${p('Limits', 'Heading2')}`
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Limit</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Hotel</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>15000 yen</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    + `${p('Page 2<w:br/>continues.')}<w:p/><w:sectPr/></w:body></w:document>`,
})

test('docx: headings become sections (## / ###, whatever the style IDs), paragraphs stay paragraphs, tables become lines', () => {
  const out = officeToMarkdown(DOCX, 'Travel.DOCX')
  assert.equal(out.kind, 'docx')
  assert.equal(out.stats.headings, 3)
  assert.equal(out.text, [
    '## Travel rules', '', 'Rules for business trips (fictional).', '', '## 予約', '', 'Book trains & hotels at least 3 days ahead.\tAsk the desk.', '',
    '### Limits', '', 'Item | Limit', 'Hotel | 15000 yen', '', 'Page 2', 'continues.',
  ].join('\n'))
})

test('xlsx: every visible sheet a section, rows as lines; shared and inline strings, numbers, booleans; empty cells kept in place', () => {
  const xlsx = zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Limits" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Days &amp; rules" sheetId="3" r:id="rId3"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="/xl/worksheets/sheet3.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Item</t></si><si><t>Limit</t></si><si><r><t>Ho</t></r><r><t>tel</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>15000</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Taxi</t></is></c><c r="C3" t="b"><v>1</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>hidden</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet3.xml': '<worksheet><sheetData><row><c r="A1" t="str"><v>Annual leave</v></c><c r="B1"><f>10+10</f><v>20</v></c></row></sheetData></worksheet>',
  })
  const out = officeToMarkdown(xlsx, 'rules.xlsx')
  assert.deepEqual(out.stats, { sheets: 2, rows: 4 })
  assert.equal(out.text, '## Limits\n\nItem | Limit\nHotel | 15000\nTaxi |  | TRUE\n\n## Days & rules\n\nAnnual leave | 20')
  assert.ok(!out.text.includes('hidden'), 'hidden sheets are left out')
})

test('untrusted files: not a zip, another format, a missing part, a stored (uncompressed) archive, too many rows, entities', () => {
  const code = (fn) => { try { fn(); return null } catch (e) { assert.ok(e instanceof OfficeError); return e.code } }
  assert.equal(code(() => officeToMarkdown(Buffer.from('%PDF-1.7 not a zip'), 'a.docx')), 'invalid_file')
  assert.equal(code(() => officeToMarkdown(DOCX, 'a.pdf')), 'unsupported_file')
  assert.equal(code(() => officeToMarkdown(zip({ 'x.txt': 'hi' }), 'a.docx')), 'invalid_file')
  assert.equal(code(() => officeToMarkdown(zip({ 'word/document.xml': `<w:document ${W}><w:body><w:p/></w:body></w:document>` }), 'a.docx')), 'text_required')
  assert.match(officeToMarkdown(zip({ 'word/document.xml': `<w:document ${W}><w:body>${p('stored')}</w:body></w:document>` }, { store: true }), 'a.docx').text, /^stored$/)
  const rows = Array.from({ length: MAX_ROWS + 10 }, (_, i) => `<row><c r="A${i + 1}"><v>${i}</v></c></row>`).join('')
  const big = officeToMarkdown(zip({ 'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>', 'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/s.xml"/></Relationships>', 'xl/worksheets/s.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>` }), 'b.xlsx')
  assert.equal(big.stats.rows, MAX_ROWS)
  assert.equal(xmlText('a &lt;b&gt; &#x41;&#66; &bogus; &#0;'), 'a <b> AB &bogus; ')
  // a zip bomb is refused by the sizes in its directory, before anything is unpacked
  const bomb = zip({ 'word/document.xml': 'x' })
  const at = bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  bomb.writeUInt32LE(2 ** 31, at + 24)
  assert.equal(code(() => readZip(bomb)), 'file_too_large')
})
