import { describe, expect, it } from 'vitest'
import { parseMarkdown } from '../src/shared/markdown.ts'

describe('markdown', () => {
  it('renders the blocks a Cursor summary uses', () => {
    const blocks = parseMarkdown(`## Summary

Resolved the conflict in \`src/app.ts\` by keeping **both** changes.

- merged imports
- kept \`parseConfig\`

See [the diff](https://github.com/acme/app/pull/1).

\`\`\`ts
const ready = true
\`\`\`

| File | Choice |
| --- | --- |
| app.ts | both |
`)

    expect(blocks).toEqual([
      { type: 'heading', level: 2, children: [{ type: 'text', text: 'Summary' }] },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'Resolved the conflict in ' },
          { type: 'code', text: 'src/app.ts' },
          { type: 'text', text: ' by keeping ' },
          { type: 'strong', children: [{ type: 'text', text: 'both' }] },
          { type: 'text', text: ' changes.' },
        ],
      },
      {
        type: 'list',
        ordered: false,
        items: [
          [{ type: 'text', text: 'merged imports' }],
          [
            { type: 'text', text: 'kept ' },
            { type: 'code', text: 'parseConfig' },
          ],
        ],
      },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'See ' },
          {
            type: 'link',
            href: 'https://github.com/acme/app/pull/1',
            children: [{ type: 'text', text: 'the diff' }],
          },
          { type: 'text', text: '.' },
        ],
      },
      { type: 'code', text: 'const ready = true' },
      {
        type: 'table',
        header: [[{ type: 'text', text: 'File' }], [{ type: 'text', text: 'Choice' }]],
        rows: [[[{ type: 'text', text: 'app.ts' }], [{ type: 'text', text: 'both' }]]],
      },
    ])
  })

  it('reads an attachment link alone on a line as a video, as GitHub shows it', () => {
    const video = 'https://github.com/user-attachments/assets/d88d0ef2-9a09-48c0-8d22-61ec576c0ad6'
    const older = 'https://github.com/acme/web/assets/9270205/d88d0ef2-9a09-48c0-8d22-61ec576c0ad6'
    expect(parseMarkdown(`Before and after:\n\n${video}\n\n  ${older}  `)).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: 'Before and after:' }] },
      { type: 'video', src: video },
      { type: 'video', src: older },
    ])
    expect(parseMarkdown(`See ${video}`)).toEqual([
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'See ' },
          { type: 'link', href: video, children: [{ type: 'text', text: video }] },
        ],
      },
    ])
    expect(parseMarkdown('https://github.com/user-attachments/files/123/report.pdf')[0]?.type).toBe('paragraph')
  })

  it('leaves unsafe links as text', () => {
    expect(parseMarkdown('[click](javascript:alert(1))')).toEqual([{ type: 'paragraph', children: [{ type: 'text', text: '[click](javascript:alert(1))' }] }])
  })

  it('keeps a details block closed unless it is marked open', () => {
    expect(
      parseMarkdown(`<details>
<summary>Hidden</summary>

Hello **there**
</details>`),
    ).toEqual([
      {
        type: 'details',
        open: false,
        summary: [{ type: 'text', text: 'Hidden' }],
        children: [
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: 'Hello ' },
              { type: 'strong', children: [{ type: 'text', text: 'there' }] },
            ],
          },
        ],
      },
    ])
    expect(parseMarkdown('<details open>\n<summary>Shown</summary>\n\nHi\n</details>')[0]).toMatchObject({
      type: 'details',
      open: true,
      summary: [{ type: 'text', text: 'Shown' }],
    })
  })

  it('uses Details as the summary when a toggle has none', () => {
    expect(parseMarkdown('<details>\n\nHi\n</details>')).toEqual([
      {
        type: 'details',
        open: false,
        summary: [{ type: 'text', text: 'Details' }],
        children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Hi' }] }],
      },
    ])
  })

  it('nests toggle blocks and leaves fenced examples alone', () => {
    const nested = parseMarkdown(`Intro

<details>
<summary>Outer</summary>

<details>
<summary>See **this**</summary>

Inside
</details>
</details>`)
    expect(nested[0]).toEqual({ type: 'paragraph', children: [{ type: 'text', text: 'Intro' }] })
    expect(nested[1]).toMatchObject({
      type: 'details',
      open: false,
      summary: [{ type: 'text', text: 'Outer' }],
    })
    const inner = nested[1]?.type === 'details' ? nested[1].children[0] : null
    expect(inner).toMatchObject({
      type: 'details',
      summary: [
        { type: 'text', text: 'See ' },
        { type: 'strong', children: [{ type: 'text', text: 'this' }] },
      ],
    })
    expect(parseMarkdown('```\n<details>\n<summary>Nope</summary>\n</details>\n```')).toEqual([
      { type: 'code', text: '<details>\n<summary>Nope</summary>\n</details>' },
    ])
  })

  it('keeps a code sample inside a toggle from closing it', () => {
    const blocks = parseMarkdown(`<details>
<summary>Sample</summary>

\`\`\`html
</details>
\`\`\`

After
</details>`)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({
      type: 'details',
      summary: [{ type: 'text', text: 'Sample' }],
    })
    const children = blocks[0]?.type === 'details' ? blocks[0].children : []
    expect(children.map((block) => block.type)).toEqual(['code', 'paragraph'])
  })

  it('shows the text of an unclosed details tag', () => {
    expect(parseMarkdown('<details>\n<summary>Hi</summary>\nVisible')).toEqual([
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Hi Visible' }],
      },
    ])
  })

  it('reads HTML comments, on their own lines or inside a line', () => {
    expect(
      parseMarkdown(`## Summary
<!-- Say what changed
and why -->
Fixed it <!-- inline --> today.

<!-- left open
Still hidden`),
    ).toEqual([
      { type: 'heading', level: 2, children: [{ type: 'text', text: 'Summary' }] },
      { type: 'comment', text: '<!-- Say what changed\nand why -->' },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'Fixed it ' },
          { type: 'comment', text: '<!-- inline -->' },
          { type: 'text', text: ' today.' },
        ],
      },
      { type: 'comment', text: '<!-- left open\nStill hidden' },
    ])
  })

  it('reads the text after a comment closes, and leaves comments in code alone', () => {
    expect(parseMarkdown('<!-- note --> Visible\n\n```\n<!-- code -->\n```')).toEqual([
      { type: 'comment', text: '<!-- note -->' },
      { type: 'paragraph', children: [{ type: 'text', text: 'Visible' }] },
      { type: 'code', text: '<!-- code -->' },
    ])
  })

  it('does not take a details tag inside a comment', () => {
    expect(parseMarkdown('<!--\n<details>\n-->\nText')).toEqual([
      { type: 'comment', text: '<!--\n<details>\n-->' },
      { type: 'paragraph', children: [{ type: 'text', text: 'Text' }] },
    ])
  })

  describe('HTML and GitHub extras in review bots comments', () => {
    const ICON = 'https://storage.googleapis.com/coderabbit_public_assets/review-comment-icons-v1'

    it('draws a <picture> as its image, keeping the dark source', () => {
      const [block] = parseMarkdown(
        `**<picture><source media="(prefers-color-scheme: dark)" srcset="${ICON}/bot-dark.svg"><img src="${ICON}/bot.svg" width="16" height="16" align="absmiddle" alt=""></picture> Major** · **Heavy lift**`,
      )
      expect(block).toEqual({
        type: 'paragraph',
        children: [
          {
            type: 'strong',
            children: [
              { type: 'image', src: `${ICON}/bot.svg`, darkSrc: `${ICON}/bot-dark.svg`, alt: '', width: 16, height: 16 },
              { type: 'text', text: ' Major' },
            ],
          },
          { type: 'text', text: ' · ' },
          { type: 'strong', children: [{ type: 'text', text: 'Heavy lift' }] },
        ],
      })
    })

    it('reads inline tags and entities', () => {
      const [block] = parseMarkdown(
        `<a href="https://github.com/a/b/pull/1#r1">Fix &apos;it&apos;</a> (<a href="https://github.com/a/b/blob/c/x.go#L7"><code>x.go:7</code></a>) <sub><i>AI</i></sub> &amp; <b>b</b><br>next`,
      )
      expect(block).toEqual({
        type: 'paragraph',
        children: [
          { type: 'link', href: 'https://github.com/a/b/pull/1#r1', children: [{ type: 'text', text: "Fix 'it'" }] },
          { type: 'text', text: ' (' },
          { type: 'link', href: 'https://github.com/a/b/blob/c/x.go#L7', children: [{ type: 'code', text: 'x.go:7' }] },
          { type: 'text', text: ') ' },
          { type: 'tag', tag: 'sub', children: [{ type: 'em', children: [{ type: 'text', text: 'AI' }] }] },
          { type: 'text', text: ' & ' },
          { type: 'strong', children: [{ type: 'text', text: 'b' }] },
          { type: 'break' },
          { type: 'text', text: 'next' },
        ],
      })
    })

    it('leaves tags it does not know, and unsafe links, as text', () => {
      expect(parseMarkdown('Use Array<string> here')).toEqual([{ type: 'paragraph', children: [{ type: 'text', text: 'Use Array<string> here' }] }])
      expect(parseMarkdown('<guideline_group> Applies to <x-note>this</x-note>')).toEqual([
        {
          type: 'paragraph',
          children: [
            { type: 'text', text: ' Applies to ' },
            { type: 'text', text: 'this' },
          ],
        },
      ])
      expect(parseMarkdown('<a href="javascript:alert(1)">x</a> <img src="http://x/y.png" alt="Badge">')).toEqual([
        {
          type: 'paragraph',
          children: [
            { type: 'text', text: 'x' },
            { type: 'text', text: ' ' },
            { type: 'text', text: 'Badge' },
          ],
        },
      ])
    })

    it('reads Graphite’s stack comment: sizes in px and an empty heading', () => {
      const blocks = parseMarkdown(
        '* **#1** <a href="https://app.graphite.com/1"><img src="https://static.graphite.dev/g.png" alt="Graphite" width="10px" height="10px"/></a>\n\n<h2></h2>\n\nManaged by Graphite.',
      )
      expect(blocks).toEqual([
        {
          type: 'list',
          ordered: false,
          items: [
            [
              { type: 'strong', children: [{ type: 'text', text: '#1' }] },
              { type: 'text', text: ' ' },
              {
                type: 'link',
                href: 'https://app.graphite.com/1',
                children: [{ type: 'image', src: 'https://static.graphite.dev/g.png', alt: 'Graphite', width: 10, height: 10 }],
              },
            ],
          ],
        },
        { type: 'paragraph', children: [{ type: 'text', text: 'Managed by Graphite.' }] },
      ])
    })

    it('turns an HTML list of findings into a list with a paragraph for each <div>', () => {
      const blocks = parseMarkdown(`<dl><dd>
<ol>
<li><a href="https://example.com/1">First</a></li>
<li><div><strong>Second</strong></div>
<div>Why it <code>matters</code>.</div>
</li>
</ol>
</dd></dl>`)
      expect(blocks).toEqual([
        { type: 'list', ordered: true, items: [[{ type: 'link', href: 'https://example.com/1', children: [{ type: 'text', text: 'First' }] }]] },
        { type: 'list', ordered: true, start: 2, items: [[{ type: 'strong', children: [{ type: 'text', text: 'Second' }] }]] },
        {
          type: 'paragraph',
          children: [
            { type: 'text', text: 'Why it ' },
            { type: 'code', text: 'matters' },
            { type: 'text', text: '.' },
          ],
        },
      ])
    })

    it('keeps a summary’s badge and drops the <dl> around a body', () => {
      const [block] = parseMarkdown(`<details>
<summary><sub><picture><img width="72" height="16" alt="Major" src="${ICON}/major.svg" /></picture></sub> 1</summary>
<dl>
<dd>
<br>

Body
</dd>
</dl>
</details>`)
      expect(block).toEqual({
        type: 'details',
        open: false,
        summary: [
          { type: 'tag', tag: 'sub', children: [{ type: 'image', src: `${ICON}/major.svg`, alt: 'Major', width: 72, height: 16 }] },
          { type: 'text', text: ' 1' },
        ],
        children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Body' }] }],
      })
    })

    it('lifts a <details> that follows a comment on the same line', () => {
      const blocks = parseMarkdown(
        '<details>\n<summary>Learnings</summary>\n\nx\n</details><!-- research --><details>\n<summary>Notion</summary>\n\nFound\n</details>',
      )
      expect(blocks.map((block) => block.type)).toEqual(['details', 'comment', 'details'])
      expect(blocks.at(-1)).toEqual({
        type: 'details',
        open: false,
        summary: [{ type: 'text', text: 'Notion' }],
        children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Found' }] }],
      })
    })

    it('emphasises _text_ only at the edges of words', () => {
      expect(parseMarkdown('_Source: Learnings_ and snake_case_name and __init__')).toEqual([
        {
          type: 'paragraph',
          children: [
            { type: 'em', children: [{ type: 'text', text: 'Source: Learnings' }] },
            { type: 'text', text: ' and snake_case_name and ' },
            { type: 'strong', children: [{ type: 'text', text: 'init' }] },
          ],
        },
      ])
      expect(parseMarkdown('a_b_ and foo__bar__')).toEqual([{ type: 'paragraph', children: [{ type: 'text', text: 'a_b_ and foo__bar__' }] }])
    })

    it('draws markdown images, such as Codex’s priority badges', () => {
      const badge = 'https://img.shields.io/badge/P1-orange?style=flat'
      expect(parseMarkdown(`**<sub><sub>![P1 Badge](${badge})</sub></sub>  Fix it**`)).toEqual([
        {
          type: 'paragraph',
          children: [
            {
              type: 'strong',
              children: [
                { type: 'tag', tag: 'sub', children: [{ type: 'tag', tag: 'sub', children: [{ type: 'image', src: badge, alt: 'P1 Badge' }] }] },
                { type: 'text', text: '  Fix it' },
              ],
            },
          ],
        },
      ])
    })

    it('reads a linked image, a title, and an image not served over https', () => {
      expect(parseMarkdown('[![CI](https://x.dev/ci.svg "Build")](https://x.dev/runs) ![Badge](http://x/y.png) !not an image')).toEqual([
        {
          type: 'paragraph',
          children: [
            { type: 'link', href: 'https://x.dev/runs', children: [{ type: 'image', src: 'https://x.dev/ci.svg', alt: 'CI' }] },
            { type: 'text', text: ' ' },
            { type: 'text', text: 'Badge' },
            { type: 'text', text: ' !not an image' },
          ],
        },
      ])
    })

    it('reads task boxes and links written as <url>', () => {
      expect(parseMarkdown('- [ ] Ask CodeRabbit\n- [x] Done\n- **Repo**: [a/b](<https://github.com/a/b>) <https://x.dev>')).toEqual([
        {
          type: 'list',
          ordered: false,
          items: [
            [
              { type: 'check', checked: false },
              { type: 'text', text: 'Ask CodeRabbit' },
            ],
            [
              { type: 'check', checked: true },
              { type: 'text', text: 'Done' },
            ],
            [
              { type: 'strong', children: [{ type: 'text', text: 'Repo' }] },
              { type: 'text', text: ': ' },
              { type: 'link', href: 'https://github.com/a/b', children: [{ type: 'text', text: 'a/b' }] },
              { type: 'text', text: ' ' },
              { type: 'link', href: 'https://x.dev', children: [{ type: 'text', text: 'https://x.dev' }] },
            ],
          ],
        },
      ])
    })

    it('reads a GitHub alert as a quote of blocks', () => {
      expect(parseMarkdown('> [!IMPORTANT]\n> ## Review skipped\n> \n> Nothing to review.')).toEqual([
        {
          type: 'quote',
          alert: 'important',
          children: [
            { type: 'heading', level: 2, children: [{ type: 'text', text: 'Review skipped' }] },
            { type: 'paragraph', children: [{ type: 'text', text: 'Nothing to review.' }] },
          ],
        },
      ])
    })
  })
  it('hides link reference definitions, as Vercel opens its comments with', () => {
    const blocks = parseMarkdown(`[vc]: #abc123:eyJpc01vbm9yZXBvIjp0cnVlfQ==
**The latest updates on your projects**.

[docs]: https://example.com "Docs"

Text then
[not]: a definition mid-paragraph`)

    expect(blocks).toEqual([
      {
        type: 'paragraph',
        children: [
          { type: 'strong', children: [{ type: 'text', text: 'The latest updates on your projects' }] },
          { type: 'text', text: '.' },
        ],
      },
      { type: 'paragraph', children: [{ type: 'text', text: 'Text then [not]: a definition mid-paragraph' }] },
    ])
  })
})
