import { createContext, Fragment, type ReactNode, useContext, useState } from 'react'
import { type Alert, parseMarkdown, type Block, type Inline } from '../shared/markdown.ts'
import { hasShortcode, useEmoji, withEmoji } from './emoji.ts'

const readiedDetails = new WeakSet<HTMLDetailsElement>()

/** Whether HTML comments (`<!-- -->`) are shown, muted. GitHub hides them, and so does the dashboard unless asked. */
export const MarkdownCommentsContext = createContext(false)

/** Where an image that is a file can be had from. Without it, one is drawn as its alt text. */
export const LocalImagesContext = createContext<((src: string) => string) | null>(null)

/** GitHub-flavoured markdown, drawn the same way everywhere. `className` adds the surface's own spacing to `.md`. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  // Draws again once the emoji list has loaded, so `:tada:` shows as 🎉.
  useEmoji(hasShortcode(text))
  const comments = useContext(MarkdownCommentsContext)
  const blocks = visible(parseMarkdown(text), comments)
  if (blocks.length === 0) return null
  return <div className={className ? `md ${className}` : 'md'}>{blocks.map((block, index) => renderBlock(block, index))}</div>
}

function visible(blocks: Block[], comments: boolean): Block[] {
  if (comments) return blocks
  return blocks.flatMap((block): Block[] => {
    switch (block.type) {
      case 'comment':
        return []
      case 'paragraph': {
        const children = withoutComments(block.children)
        return children.some((node) => node.type !== 'break' && (node.type !== 'text' || node.text.trim())) ? [{ ...block, children }] : []
      }
      case 'heading':
        return [{ ...block, children: withoutComments(block.children) }]
      case 'quote':
        return [{ ...block, children: visible(block.children, false) }]
      case 'list':
        return [{ ...block, items: block.items.map(withoutComments) }]
      case 'table':
        return [{ ...block, header: block.header.map(withoutComments), rows: block.rows.map((row) => row.map(withoutComments)) }]
      case 'details':
        return [{ ...block, summary: withoutComments(block.summary), children: visible(block.children, false) }]
      default:
        return [block]
    }
  })
}

function withoutComments(nodes: Inline[]): Inline[] {
  return nodes.flatMap((node): Inline[] => {
    if (node.type === 'comment') return []
    if ('children' in node) return [{ ...node, children: withoutComments(node.children) }]
    return [node]
  })
}

function renderBlock(block: Block, key: number): ReactNode {
  switch (block.type) {
    case 'comment':
      return (
        <div key={key} className="md-comment">
          {block.text}
        </div>
      )
    case 'heading': {
      const content = renderInlines(block.children)
      if (block.level === 1) return <h1 key={key}>{content}</h1>
      if (block.level === 2) return <h2 key={key}>{content}</h2>
      return <h3 key={key}>{content}</h3>
    }
    case 'paragraph':
      return <p key={key}>{renderInlines(block.children)}</p>
    case 'list': {
      const items = block.items.map((item, index) => <li key={index}>{renderInlines(item)}</li>)
      if (!block.ordered) return <ul key={key}>{items}</ul>
      return (
        <ol key={key} start={block.start}>
          {items}
        </ol>
      )
    }
    case 'quote':
      return (
        <blockquote key={key} className={block.alert ? `md-alert md-alert-${block.alert}` : undefined}>
          {block.alert ? <p className="md-alert-title">{ALERT_TITLES[block.alert]}</p> : null}
          {block.children.map((child, index) => renderBlock(child, index))}
        </blockquote>
      )
    case 'code':
      return (
        <pre key={key}>
          <code>{block.text}</code>
        </pre>
      )
    case 'table':
      return (
        <table key={key}>
          <thead>
            <tr>
              {block.header.map((cell, index) => (
                <th key={index}>{renderInlines(cell)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex}>{renderInlines(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )
    case 'rule':
      return <hr key={key} />
    case 'details':
      return <DetailsBlock key={key} block={block} />
    case 'video':
      return <Video key={key} src={block.src} />
  }
}

/** A video attached on GitHub. It plays through the server, which can sign in to GitHub; if it won't load, its link is shown instead. */
function Video({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      <p>
        <a className="external" href={src} target="_blank" rel="noreferrer">
          {src}
        </a>
      </p>
    )
  }
  return (
    // biome-ignore lint/a11y/useMediaCaption: GitHub attachments come with no captions to show
    <video
      className="md-video"
      src={`/api/attachment?url=${encodeURIComponent(src)}`}
      controls
      playsInline
      preload="metadata"
      onError={() => setFailed(true)}
    />
  )
}

const ALERT_TITLES: Record<Alert, string> = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' }

function DetailsBlock({ block }: { block: Extract<Block, { type: 'details' }> }) {
  return (
    <details
      className="md-details"
      ref={(node) => {
        if (!node || readiedDetails.has(node)) return
        readiedDetails.add(node)
        node.open = block.open
      }}
    >
      <summary>{renderInlines(block.summary)}</summary>
      {block.children.length > 0 ? <div className="md-details-body">{block.children.map((child, index) => renderBlock(child, index))}</div> : null}
    </details>
  )
}

function renderInlines(nodes: Inline[]): ReactNode[] {
  // biome-ignore lint/suspicious/useIterableCallbackReturn: the switch covers every kind of node, which the type checker holds it to
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={index}>{withEmoji(node.text)}</Fragment>
      case 'break':
        return <br key={index} />
      case 'comment':
        return (
          <span key={index} className="md-comment">
            {node.text}
          </span>
        )
      case 'code':
        return <code key={index}>{node.text}</code>
      case 'strong':
        return <strong key={index}>{renderInlines(node.children)}</strong>
      case 'em':
        return <em key={index}>{renderInlines(node.children)}</em>
      case 'image':
        return <Image key={index} node={node} />
      case 'tag': {
        const Tag = node.tag
        return <Tag key={index}>{renderInlines(node.children)}</Tag>
      }
      case 'check':
        return <input key={index} className="md-check" type="checkbox" checked={node.checked} disabled readOnly />
      case 'link':
        return (
          <a key={index} className="external" href={node.href} target="_blank" rel="noreferrer">
            {renderInlines(node.children)}
          </a>
        )
    }
  })
}

/** An image that is a file, opened in full by clicking it. The file may be gone by now, as agents' screenshots often are. */
function LocalImage({ src, alt }: { src: string; alt: string }) {
  const addressOf = useContext(LocalImagesContext)
  const [failed, setFailed] = useState(false)
  if (!addressOf || failed) return alt || 'Image'
  const address = addressOf(src)
  return (
    <a href={address} target="_blank" rel="noreferrer">
      <img className="md-img md-img-local" src={address} alt={alt} loading="lazy" onError={() => setFailed(true)} />
    </a>
  )
}

/** An image from a comment. One with a dark variant draws both, and the theme's stylesheet shows the one that fits. */
function Image({ node }: { node: Extract<Inline, { type: 'image' }> }) {
  if (node.local) return <LocalImage src={node.src} alt={node.alt} />
  const shared = { width: node.width, height: node.height, loading: 'lazy', referrerPolicy: 'no-referrer' } as const
  if (!node.darkSrc) return <img className="md-img" src={node.src} alt={node.alt} {...shared} />
  return (
    <>
      <img className="md-img md-img-dark" src={node.darkSrc} alt={node.alt} {...shared} />
      <img className="md-img md-img-light" src={node.src} alt={node.alt} {...shared} />
    </>
  )
}
