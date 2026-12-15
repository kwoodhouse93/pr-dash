// Colours code by a small scanner for each language: keywords, strings, comments, numbers, types and calls.
// It reads one line at a time and carries an open block comment or multi-line string to the next, which is
// what a diff needs: lines arrive in runs. A hunk can start inside a string, so `openingState` guesses where it starts.

export type TokenKind = 'kw' | 'str' | 'com' | 'num' | 'type' | 'fn' | 'lit' | 'tag' | 'plain'

export type Token = { kind: TokenKind; text: string }

/** Inside a block comment or a string that runs on, and what closes it. A heredoc closes only on a line holding nothing else. */
export type ScanState = { close: string; kind: 'com' | 'str'; ownLine?: true } | null

type Language = {
  name: string
  keywords: Set<string>
  literals?: Set<string>
  types?: Set<string>
  /** A capitalised name is a type, as in Go, TypeScript and Python. */
  capsAreTypes?: boolean
  caseInsensitive?: boolean
  lineComments?: string[]
  blocks?: [open: string, close: string][]
  /** Longest first, so `"""` is found before `"`. */
  strings?: string[]
  /** Strings that can run over lines, and take no escapes while they do. */
  multiline?: string[]
  /** `<<EOT` and `<<-EOT` open a string that runs to a line holding only `EOT`. */
  heredocs?: boolean
  /** JSX: `<div` and `</Card` name an element. */
  tags?: boolean
}

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean))

const C_COMMENTS = { lineComments: ['//'], blocks: [['/*', '*/']] as [string, string][] }

const GO: Language = {
  name: 'Go',
  keywords: words(
    'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var',
  ),
  literals: words('true false nil iota'),
  types: words('string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 bool byte rune error any'),
  capsAreTypes: true,
  ...C_COMMENTS,
  strings: ['"', "'", '`'],
  multiline: ['`'],
}

const TS_KEYWORDS =
  'abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield'

const typescript = (name: string, tags = false): Language => ({
  name,
  tags,
  keywords: words(TS_KEYWORDS),
  literals: words('true false null undefined NaN Infinity'),
  types: words('string number boolean any unknown never object symbol bigint'),
  capsAreTypes: true,
  ...C_COMMENTS,
  strings: ['"', "'", '`'],
  multiline: ['`'],
})

const PYTHON: Language = {
  name: 'Python',
  keywords: words(
    'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case',
  ),
  literals: words('True False None self cls'),
  capsAreTypes: true,
  lineComments: ['#'],
  strings: ['"""', "'''", '"', "'"],
  multiline: ['"""', "'''"],
}

const SQL: Language = {
  name: 'SQL',
  caseInsensitive: true,
  keywords: words(
    'select from where insert into values update set delete create table index unique primary key foreign references not and or on join left right inner outer full group by order having limit offset as alter add drop column constraint if exists returning distinct case when then else end in is like ilike begin commit rollback with union all cascade conflict do nothing asc desc using check type enum view trigger function returns language',
  ),
  literals: words('true false null default now current_timestamp'),
  types: words(
    'int integer bigint smallint text varchar char boolean bool timestamp timestamptz date time interval uuid jsonb json numeric decimal serial bigserial real double precision bytea',
  ),
  lineComments: ['--'],
  blocks: [['/*', '*/']],
  strings: ["'"],
}

const SHELL: Language = {
  name: 'Shell',
  keywords: words('if then else elif fi for while until do done case esac in function return export local set unset echo exit source'),
  lineComments: ['#'],
  strings: ['"', "'"],
}

const YAML: Language = {
  name: 'YAML',
  keywords: new Set(),
  literals: words('true false null yes no on off'),
  lineComments: ['#'],
  strings: ['"', "'"],
}

const JSON_LANGUAGE: Language = { name: 'JSON', keywords: new Set(), literals: words('true false null'), strings: ['"'] }

const CSS: Language = {
  name: 'CSS',
  keywords: words('important media supports keyframes import from to'),
  blocks: [['/*', '*/']],
  strings: ['"', "'"],
}

const RUST: Language = {
  name: 'Rust',
  keywords: words(
    'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while',
  ),
  literals: words('true false None Some Ok Err'),
  types: words('i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String'),
  capsAreTypes: true,
  ...C_COMMENTS,
  strings: ['"'],
}

const PRISMA: Language = {
  name: 'Prisma',
  keywords: words('model enum datasource generator type view'),
  literals: words('true false null'),
  types: words('String Int BigInt Float Decimal Boolean DateTime Json Bytes'),
  capsAreTypes: true,
  lineComments: ['//'],
  strings: ['"'],
}

const GRAPHQL: Language = {
  name: 'GraphQL',
  keywords: words('query mutation subscription fragment on type interface union enum input scalar schema extend implements directive repeatable'),
  literals: words('true false null'),
  types: words('Int Float String Boolean ID'),
  capsAreTypes: true,
  lineComments: ['#'],
  strings: ['"""', '"'],
  multiline: ['"""'],
}

const HCL: Language = {
  name: 'HCL',
  keywords: words(
    'resource data variable output module provider terraform locals moved import removed check ephemeral backend lifecycle provisioner dynamic for in if else endif endfor',
  ),
  literals: words('true false null'),
  types: words('string number bool list map set object tuple any'),
  lineComments: ['#', '//'],
  blocks: [['/*', '*/']],
  strings: ['"'],
  heredocs: true,
}

const TERRAFORM: Language = { ...HCL, name: 'Terraform' }

const BY_EXTENSION: Record<string, Language> = {
  go: GO,
  ts: typescript('TypeScript'),
  mts: typescript('TypeScript'),
  cts: typescript('TypeScript'),
  tsx: typescript('TSX', true),
  js: typescript('JavaScript'),
  mjs: typescript('JavaScript'),
  cjs: typescript('JavaScript'),
  jsx: typescript('JSX', true),
  py: PYTHON,
  sql: SQL,
  sh: SHELL,
  bash: SHELL,
  zsh: SHELL,
  yml: YAML,
  yaml: YAML,
  toml: { ...YAML, name: 'TOML' },
  json: JSON_LANGUAGE,
  css: CSS,
  scss: { ...CSS, name: 'SCSS', lineComments: ['//'] },
  rs: RUST,
  prisma: PRISMA,
  graphql: GRAPHQL,
  graphqls: GRAPHQL,
  gql: GRAPHQL,
  tf: TERRAFORM,
  tfvars: TERRAFORM,
  hcl: HCL,
}

/** The language a file is written in, judged by its name. Null for anything not coloured. */
export function languageOf(path: string): Language | null {
  const name = path.split('/').at(-1) ?? path
  if (name === 'Dockerfile' || name === 'Makefile') return { ...SHELL, name }
  const dot = name.lastIndexOf('.')
  return dot < 0 ? null : (BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null)
}

const NUMBER = /\d[\w.]*/y
const WORD = /[A-Za-z_$][\w$]*/y
const HEREDOC = /<<-?([A-Za-z_][\w-]*)\s*$/y
const TAG = /(<\/?)([A-Za-z][\w.-]*)/y

export function highlightLine(text: string, language: Language | null, state: ScanState): { tokens: Token[]; state: ScanState } {
  if (!language) return { tokens: [{ kind: 'plain', text }], state: null }
  const tokens: Token[] = []
  let plain = ''
  const push = (kind: TokenKind, part: string) => {
    if (!part) return
    if (kind === 'plain') {
      plain += part
      return
    }
    if (plain) tokens.push({ kind: 'plain', text: plain })
    plain = ''
    tokens.push({ kind, text: part })
  }
  const done = (next: ScanState) => {
    if (plain) tokens.push({ kind: 'plain', text: plain })
    return { tokens, state: next }
  }

  let at = 0
  if (state) {
    const end = state.ownLine && text.trim() !== state.close ? -1 : text.indexOf(state.close)
    if (end < 0) {
      push(state.kind, text)
      return done(state)
    }
    at = end + state.close.length
    push(state.kind, text.slice(0, at))
  }

  while (at < text.length) {
    if (language.lineComments?.some((mark) => text.startsWith(mark, at))) {
      push('com', text.slice(at))
      return done(null)
    }
    const block = language.blocks?.find(([open]) => text.startsWith(open, at))
    if (block) {
      const end = text.indexOf(block[1], at + block[0].length)
      if (end < 0) {
        push('com', text.slice(at))
        return done({ close: block[1], kind: 'com' })
      }
      push('com', text.slice(at, end + block[1].length))
      at = end + block[1].length
      continue
    }
    const quote = language.strings?.find((mark) => text.startsWith(mark, at))
    if (quote) {
      const runsOn = language.multiline?.includes(quote) ?? false
      let end = at + quote.length
      while (end < text.length && !text.startsWith(quote, end)) end += !runsOn && text[end] === '\\' ? 2 : 1
      if (end >= text.length) {
        push('str', text.slice(at))
        return done(runsOn ? { close: quote, kind: 'str' } : null)
      }
      push('str', text.slice(at, end + quote.length))
      at = end + quote.length
      continue
    }
    HEREDOC.lastIndex = at
    const heredoc = language.heredocs ? HEREDOC.exec(text) : null
    if (heredoc) {
      push('str', heredoc[0])
      return done({ close: heredoc[1]!, kind: 'str', ownLine: true })
    }
    const before = at > 0 ? text[at - 1]! : ''
    // After a name, `<` opens type arguments, as in `useState<string>`, so only a `<` that follows anything else is a tag.
    TAG.lastIndex = at
    const tag = language.tags && !/[\w$)\]]/.test(before) ? TAG.exec(text) : null
    if (tag) {
      push('plain', tag[1]!)
      push('tag', tag[2]!)
      at += tag[0].length
      continue
    }
    NUMBER.lastIndex = at
    const number = !/[\w$]/.test(before) ? NUMBER.exec(text) : null
    if (number) {
      push('num', number[0])
      at += number[0].length
      continue
    }
    WORD.lastIndex = at
    const word = WORD.exec(text)
    if (word) {
      push(wordKind(word[0], language, text, at + word[0].length, before), word[0])
      at += word[0].length
      continue
    }
    push('plain', text[at]!)
    at += 1
  }
  return done(null)
}

function wordKind(word: string, language: Language, text: string, after: number, before: string): TokenKind {
  const key = language.caseInsensitive ? word.toLowerCase() : word
  // A name after a dot is a field or method, whatever it is called.
  const member = before === '.'
  if (!member && language.keywords.has(key)) return 'kw'
  if (!member && language.literals?.has(key)) return 'lit'
  if (/^\s*(<[^()]*>)?\s*\(/.test(text.slice(after, after + 80))) return 'fn'
  if (language.types?.has(key)) return 'type'
  // `uuid.UUID` and `React.ReactNode` are types reached through a package.
  if (language.capsAreTypes && /^[A-Z]/.test(word)) return 'type'
  return 'plain'
}

/** The state after reading these lines, starting in `state`. */
export function stateAfter(texts: string[], language: Language | null, state: ScanState = null): ScanState {
  for (const text of texts) state = highlightLine(text, language, state).state
  return state
}

/**
 * The state a run of lines from the middle of a file most likely starts in. A hunk can begin inside a Go raw string or a
 * Python docstring, and then its closing quote reads as an opening one and colours the rest of the hunk as a string. If
 * reading from nothing leaves such a string open, but reading from inside one closes everything, the run began inside one.
 */
export function openingState(texts: string[], language: Language | null): ScanState {
  const end = stateAfter(texts, language)
  if (end?.kind !== 'str') return null
  return stateAfter(texts, language, end) === null ? end : null
}
