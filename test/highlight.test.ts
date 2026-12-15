import { describe, expect, it } from 'vitest'
import { highlightLine, languageOf, openingState, type ScanState } from '../src/web/diff/highlight.ts'

const kinds = (text: string, path: string, state: ScanState = null) =>
  highlightLine(text, languageOf(path), state)
    .tokens.filter((token) => token.kind !== 'plain')
    .map((token) => `${token.kind}:${token.text}`)

describe('highlightLine', () => {
  it.each([
    {
      name: 'Go',
      path: 'a.go',
      text: 'func (s *Service) Get(id uuid.UUID) error { return nil } // done',
      want: ['kw:func', 'type:Service', 'fn:Get', 'type:UUID', 'type:error', 'kw:return', 'lit:nil', 'com:// done'],
    },
    { name: 'TypeScript', path: 'a.tsx', text: "const total: number = sum(items, 'x') + 2", want: ['kw:const', 'type:number', 'fn:sum', "str:'x'", 'num:2'] },
    {
      name: 'SQL in any case',
      path: 'q.sql',
      text: 'SELECT id FROM chats WHERE expires_at < now() -- old',
      want: ['kw:SELECT', 'kw:FROM', 'kw:WHERE', 'lit:now', 'com:-- old'],
    },
    { name: 'Python', path: 'a.py', text: 'def run(self): return None  # skip', want: ['kw:def', 'fn:run', 'lit:self', 'kw:return', 'lit:None', 'com:# skip'] },
    {
      name: 'GraphQL',
      path: 'schema.graphql',
      text: 'type Deal implements Node { id: ID!, name(locale: String = "en"): String } # shown',
      want: ['kw:type', 'type:Deal', 'kw:implements', 'type:Node', 'type:ID', 'fn:name', 'type:String', 'str:"en"', 'type:String', 'com:# shown'],
    },
    {
      name: 'Terraform',
      path: 'main.tf',
      text: 'resource "aws_s3_bucket" "logs" { count = var.on ? 1 : length(var.names) } # kept',
      want: ['kw:resource', 'str:"aws_s3_bucket"', 'str:"logs"', 'num:1', 'fn:length', 'com:# kept'],
    },
    { name: 'a Terraform variables file', path: 'prod.tfvars', text: 'enabled = true // on', want: ['lit:true', 'com:// on'] },
    { name: 'an escaped quote', path: 'a.ts', text: 'say("a \\"b\\" c")', want: ['fn:say', 'str:"a \\"b\\" c"'] },
    { name: 'a field named like a keyword', path: 'a.ts', text: 'item.default = 1', want: ['num:1'] },
    {
      name: 'JSX elements but not type arguments',
      path: 'a.tsx',
      text: 'return <Card open={useState<boolean>(x)}></Card>',
      want: ['kw:return', 'tag:Card', 'fn:useState', 'type:boolean', 'tag:Card'],
    },
  ])('colours $name', ({ path, text, want }) => {
    expect(kinds(text, path)).toEqual(want)
  })

  it('carries a block comment and a raw string on to the next line', () => {
    const opened = highlightLine('x := 1 /* starts', languageOf('a.go'), null)
    expect(opened.state).toEqual({ close: '*/', kind: 'com' })
    expect(kinds('still */ y := `raw', 'a.go', opened.state)).toEqual(['com:still */', 'str:`raw'])
    expect(highlightLine('still */ y := `raw', languageOf('a.go'), opened.state).state).toEqual({ close: '`', kind: 'str' })
  })

  it('reads a Terraform heredoc as a string up to the line that holds only its marker', () => {
    const opened = highlightLine('  user_data = <<-EOT', languageOf('main.tf'), null).state
    expect(kinds('  user_data = <<-EOT', 'main.tf')).toEqual(['str:<<-EOT'])
    for (const line of ['rm -rf /var/log/*', 'echo "EOT is not the end"']) {
      const read = highlightLine(line, languageOf('main.tf'), opened)
      expect(read.tokens).toEqual([{ kind: 'str', text: line }])
      expect(read.state).toEqual(opened)
    }
    expect(highlightLine('  EOT', languageOf('main.tf'), opened)).toEqual({ tokens: [{ kind: 'str', text: '  EOT' }], state: null })
  })

  it('leaves a file it does not know as plain text', () => {
    expect(highlightLine('anything at all', languageOf('notes.txt'), null).tokens).toEqual([{ kind: 'plain', text: 'anything at all' }])
  })
})

describe('openingState', () => {
  const go = languageOf('a.go')

  it('starts a hunk inside a raw string when its closing backtick would otherwise open one', () => {
    const hunk = ['\t"minimum": {"from": null},', '}`, string(events["changed"].Changes))', '', 'sent := emails(t, inv)']
    expect(openingState(hunk, go)).toEqual({ close: '`', kind: 'str' })
  })

  it('starts outside when the hunk reads cleanly from nothing', () => {
    expect(openingState(['x := `raw`', 'y := 1'], go)).toBeNull()
  })

  it('starts outside when neither reading closes everything', () => {
    expect(openingState(['x := `a` + `b', 'y := `c` + `d'], go)).toBeNull()
  })
})
