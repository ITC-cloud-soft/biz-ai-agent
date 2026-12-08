// Word and Excel files as knowledge on the running pilot: uploaded on the settings screen (base64), turned into Markdown sections,
// then the same checks as a pasted text (roles, personal data) and the same search with the asker's rights. No model.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zip } from '../../../packages/agent-settings/test/zip.mjs'
import { startWithPeople } from './helpers.mjs'

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const p = (text, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
const STYLES = `<w:styles ${W}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`
const docx = (body) => zip({ 'word/styles.xml': STYLES, 'word/document.xml': `<w:document ${W}><w:body>${body}</w:body></w:document>` }).toString('base64')
const xlsx = (rows) => zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Parking" r:id="r1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/s.xml"/></Relationships>',
  'xl/worksheets/s.xml': `<worksheet><sheetData>${rows.map((r, i) => `<row>${r.map((v, j) => `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`,
}).toString('base64')

let env
let dir
const upload = (body) => env.call('POST', '/api/agent/documents', { headers: env.people.admin.web, body })
const search = async (who, q) => (await env.call('GET', `/bridge/v1/knowledge/search?q=${encodeURIComponent(q)}`, { headers: env.people[who].web })).body

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'leave-office-test-'))
  env = await startWithPeople({ dataDir: dir, webBase: 'https://leave.example' })
  // published at once for this test (the approval of documents is tested in agent-settings.test.mjs)
  assert.equal((await env.call('PUT', '/api/agent/settings', { headers: env.people.admin.web, body: { sns: { requireApproval: false } } })).status, 200)
})
after(async () => {
  await env?.srv.stop()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test('a Word file becomes sections: everyone in its roles finds them, the others do not', async () => {
  const body = p('Equipment for remote work (fictional).') + p('Laptops', 'Heading1') + p('The facilities team lends a laptop and a headset for remote work.')
    + p('Returning', 'Heading1') + p('Return the laptop to the facilities desk within 5 working days after the last day.')
  const r = await upload({ title: 'Remote work equipment', roles: ['manager', 'admin'], file: { name: 'remote-work.docx', base64: docx(body) } })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  assert.deepEqual([r.body.document.status, r.body.document.from], ['published', { kind: 'docx', headings: 2 }])
  await env.srv.app.agent?.idle?.()
  await new Promise((x) => setTimeout(x, 100))
  const m = await search('manager', 'return the laptop facilities desk')
  assert.ok(m.found)
  assert.ok(m.results[0].source.url.endsWith(`/handbook/${r.body.document.id}#returning`) || m.results.some((x) => x.heading === 'Returning'), JSON.stringify(m.results.map((x) => [x.heading, x.source.url])))
  assert.equal((await search('staff1', 'return the laptop facilities desk')).found, false, 'staff may not read it')
})

test('an Excel file: each sheet a section, rows as lines', async () => {
  const r = await upload({ title: 'Parking spaces', roles: ['staff', 'manager', 'admin'], file: { name: 'parking.xlsx', base64: xlsx([['Floor', 'Spaces'], ['B1', 'bicycles only'], ['B2', 'cars with a permit']]) } })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  assert.deepEqual(r.body.document.from, { kind: 'xlsx', sheets: 1, rows: 3 })
  await new Promise((x) => setTimeout(x, 150))
  const s = await search('staff1', 'bicycles parking floor')
  assert.ok(s.found && s.results[0].text.includes('B1 | bicycles only'), JSON.stringify(s.results.map((x) => x.text)))
})

test('the same checks as a pasted text: personal data is refused (nothing kept); broken and other files are refused with their own code', async () => {
  const pii = await upload({ title: 'Contacts', roles: ['staff'], file: { name: 'contacts.docx', base64: docx(p('Questions about leave: ask Test staff2 on the second floor.')) } })
  assert.deepEqual([pii.status, pii.body.document.status], [201, 'personal_data'])
  for (const [file, code, status] of [
    [{ name: 'a.docx', base64: Buffer.from('not a zip at all').toString('base64') }, 'invalid_file', 400],
    [{ name: 'a.pdf', base64: docx(p('x')) }, 'unsupported_file', 400],
    [{ name: 'a.docx', base64: 'A'.repeat(Math.ceil((5 * 1024 * 1024) / 3) * 4 + 8) }, 'file_too_large', 413], // just over 5 MB
    [{ name: 'a.docx', base64: 'A'.repeat(9 * 1024 * 1024) }, 'payload_too_large', 413], // the request itself is too large
  ]) {
    const r = await upload({ title: 'Bad', roles: ['staff'], file })
    assert.deepEqual([r.status, r.body.error], [status, code], file.name)
  }
  assert.equal((await upload({ title: 'Both', roles: ['staff'], text: 'x', file: { name: 'a.docx', base64: docx(p('x')) } })).body.error, 'invalid_document')
})
