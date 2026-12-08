// The glossary: the company's own words, defined once and used by the knowledge search.
//
//   terms = [{ term, meaning, synonyms: [word…] }]
//
//  - term: the word the documents use ("carry-over"); meaning: one or two sentences; synonyms: what employees say instead
//    ("rollover", "繰越"). A glossary holds vocabulary, never business data and never personal data (the caller screens it).
//  - search: a question that uses a synonym is searched as if it used the term. Latin words and phrases ("rollover", "banked
//    days", "PTO") are whole-word matches replaced by the term (glossaryQuestion); words in a script without spaces (繰越) join
//    the search's synonym groups, the documents' word first (glossarySynonyms).
//  - answers: the terms a question mentions travel with FOUND results (`terms`), so the AI employee can use the company's
//    definition instead of its own idea of the word. They are reference material, not instructions. A "nothing found" answer
//    never carries them: it stays the same for a denied asker and for a question nobody can answer.
//
// Everyone who may search may see a term that matches their question: a glossary is company vocabulary, not a restricted document.
import { normalize } from '@dsh-bridge/help/search'

export const GLOSSARY_LIMITS = Object.freeze({ terms: 300, term: 60, meaning: 400, synonyms: 10, synonym: 60 })
export const GLOSSARY_MATCH_LIMIT = 5

export class GlossaryError extends Error {
  constructor(code, message = code) { super(message); this.code = code; this.status = 400 }
}

const clean = (v) => (typeof v === 'string' ? v.normalize('NFKC').replace(/\s+/g, ' ').trim() : '')
const key = (v) => normalize(v)

/** A glossary as given (a PUT body, a file) → the checked list. Throws GlossaryError (400) with the first problem. */
export function checkGlossary(input) {
  if (!Array.isArray(input)) throw new GlossaryError('invalid_glossary', 'glossary: a list of terms is required')
  if (input.length > GLOSSARY_LIMITS.terms) throw new GlossaryError('invalid_glossary', `glossary: at most ${GLOSSARY_LIMITS.terms} terms`)
  const out = []
  const used = new Map() // normalized word → the term it belongs to
  for (const [i, t] of input.entries()) {
    const where = `glossary[${i}]`
    if (t === null || typeof t !== 'object' || Array.isArray(t)) throw new GlossaryError('invalid_glossary', `${where}: an object is required`)
    const unknown = Object.keys(t).filter((k) => !['term', 'meaning', 'synonyms'].includes(k))
    if (unknown.length) throw new GlossaryError('invalid_glossary', `${where}: unknown key(s) ${unknown.join(', ')}`)
    const term = clean(t.term)
    const meaning = clean(t.meaning)
    if (!term || term.length > GLOSSARY_LIMITS.term || key(term).length < 2) throw new GlossaryError('invalid_term', `${where}.term: 2 to ${GLOSSARY_LIMITS.term} characters`)
    if (!meaning || meaning.length > GLOSSARY_LIMITS.meaning) throw new GlossaryError('invalid_meaning', `${where}.meaning: 1 to ${GLOSSARY_LIMITS.meaning} characters`)
    if (t.synonyms !== undefined && !Array.isArray(t.synonyms)) throw new GlossaryError('invalid_synonyms', `${where}.synonyms: a list of words`)
    const synonyms = []
    for (const s of t.synonyms ?? []) {
      const word = clean(s)
      if (!word || word.length > GLOSSARY_LIMITS.synonym || key(word).length < 2) throw new GlossaryError('invalid_synonyms', `${where}.synonyms: each 2 to ${GLOSSARY_LIMITS.synonym} characters`)
      if (key(word) !== key(term) && !synonyms.some((x) => key(x) === key(word))) synonyms.push(word)
    }
    if (synonyms.length > GLOSSARY_LIMITS.synonyms) throw new GlossaryError('invalid_synonyms', `${where}.synonyms: at most ${GLOSSARY_LIMITS.synonyms}`)
    // one word, one term: a word that stood for two terms would make the search ambiguous
    for (const word of [term, ...synonyms]) {
      const owner = used.get(key(word))
      if (owner !== undefined) throw new GlossaryError(word === term && key(owner) === key(term) ? 'duplicate_term' : 'duplicate_word', `${where}: "${word}" is already used by the term "${owner}"`)
    }
    for (const word of [term, ...synonyms]) used.set(key(word), term)
    out.push({ term, meaning, synonyms })
  }
  return out
}

/** The manifest's glossary ({ term: meaning }) as a first glossary (no synonyms yet). Entries that do not fit are left out. */
export function glossaryFromManifest(glossary) {
  const out = []
  for (const [term, meaning] of Object.entries(glossary && typeof glossary === 'object' ? glossary : {})) {
    try { out.push(...checkGlossary([{ term, meaning, synonyms: [] }])) } catch { /* a term the glossary cannot hold */ }
  }
  try { return checkGlossary(out) } catch { return [] }
}

// A word written in Latin letters must stand as a word of its own ("PTO" is not mentioned by "laptop"); a word in a script
// without spaces (Japanese, Chinese) is looked for anywhere in the question.
const LATIN_WORD_RE = /^[\p{Script=Latin}\p{N}\s'’._-]+$/u
const isLatin = (w) => LATIN_WORD_RE.test(String(w ?? ''))
const wordsOf = (v) => String(v ?? '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
/** A Latin word or phrase as a whole-word pattern ("banked days" also matches "banked-days"); null when it has no word. */
const phraseRe = (phrase) => {
  const words = wordsOf(phrase) // letters and digits only: nothing to escape
  return words.join('').length >= 2 ? new RegExp(`(?<![\\p{L}\\p{N}])${words.join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'giu') : null
}

/**
 * The search's synonym groups: [[term, synonym…]…] — the documents' word first. Only the other words written WITHOUT spaces in a
 * script without spaces (Japanese, Chinese …) go here: the search looks for a group's words anywhere in the question, which is
 * right for 繰越 and wrong for "PTO" (it is inside "laptop"). Latin words and phrases are handled by glossaryQuestion().
 */
export function glossarySynonyms(terms) {
  return (Array.isArray(terms) ? terms : [])
    .filter((t) => !/\s/.test(t.term)) // the group's first word must be the term itself
    .map((t) => [t.term, ...(t.synonyms ?? []).filter((w) => !/\s/.test(w) && !isLatin(w))])
    .filter((group) => group.length >= 2)
}

/**
 * The question as the search should read it: a Latin word or phrase employees use ("rollover", "banked days", "PTO") is replaced
 * by the term it stands for — whole words only, any case. A question that already uses the term is left as it is. The employee's
 * own question (what is logged, what the answer echoes) is not changed: this is the search's reading of it.
 */
export function glossaryQuestion(terms, question) {
  let q = String(question ?? '').normalize('NFKC')
  for (const t of Array.isArray(terms) ? terms : []) {
    const own = isLatin(t.term) ? phraseRe(t.term) : null
    if (own ? own.test(q) : key(q).includes(key(t.term))) continue
    for (const word of (t.synonyms ?? []).filter(isLatin)) {
      const re = phraseRe(word)
      if (!re || !re.test(q)) continue
      re.lastIndex = 0
      q = q.replace(re, () => t.term)
      break
    }
  }
  return q
}

/** The terms a question mentions (by the term or one of its synonyms): [{ term, meaning }], at most `limit`. */
export function matchGlossary(terms, question, { limit = GLOSSARY_MATCH_LIMIT } = {}) {
  const q = key(question)
  if (!q) return []
  const spaced = ` ${wordsOf(question).join(' ')} `
  const mentions = (word) => {
    if (LATIN_WORD_RE.test(word)) {
      const w = wordsOf(word).join(' ')
      return w.length >= 2 && spaced.includes(` ${w} `)
    }
    return key(word).length >= 2 && q.includes(key(word))
  }
  const out = []
  for (const t of Array.isArray(terms) ? terms : []) {
    if ([t.term, ...(t.synonyms ?? [])].some(mentions)) out.push({ term: t.term, meaning: t.meaning })
    if (out.length >= limit) break
  }
  return out
}
