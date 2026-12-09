import { type CSSProperties, type ReactNode, useMemo, useState } from 'react'
import type { DiffFile, TreeNode } from '../../shared/diff.ts'
import { formatCount } from '../format.ts'
import { Icon } from '../icons.tsx'

const STATUS_MARK: Record<DiffFile['status'], string> = {
  added: 'A',
  removed: 'D',
  modified: 'M',
  renamed: 'R',
  copied: 'C',
  changed: 'M',
  unchanged: '·',
}

/** The tree with only the files whose path holds `query`, and the folders on the way to them. */
function filterTree(nodes: TreeNode[], query: string): TreeNode[] {
  if (!query) return nodes
  return nodes.flatMap((node): TreeNode[] => {
    if (node.kind === 'file') return node.file.path.toLowerCase().includes(query) ? [node] : []
    const children = filterTree(node.children, query)
    return children.length ? [{ ...node, children }] : []
  })
}

export function FileTree({
  nodes,
  active,
  viewed,
  talk,
  onPick,
}: {
  nodes: TreeNode[]
  /** The file at the top of the diff. */
  active: string | null
  viewed: (file: DiffFile) => boolean
  /** Threads and pending comments on each file, by path. */
  talk: Map<string, number>
  onPick: (path: string) => void
}) {
  const [query, setQuery] = useState('')
  const [shut, setShut] = useState<Set<string>>(new Set())
  const needle = query.trim().toLowerCase()
  const shown = useMemo(() => filterTree(nodes, needle), [nodes, needle])

  const render = (items: TreeNode[], depth: number) =>
    items.map((node) => {
      const indent = { paddingLeft: `${8 + depth * 12}px` }
      if (node.kind === 'dir') {
        const open = needle !== '' || !shut.has(node.path)
        return (
          <li key={`d:${node.path}`}>
            <button
              type="button"
              className="dv-tree-dir"
              style={indent}
              aria-expanded={open}
              onClick={() =>
                setShut((current) => {
                  const next = new Set(current)
                  if (next.has(node.path)) next.delete(node.path)
                  else next.add(node.path)
                  return next
                })
              }
            >
              <Icon name="caret" className="dv-tree-caret" />
              <span className="dv-tree-label">{node.name}</span>
            </button>
            {open ? <ul>{render(node.children, depth + 1)}</ul> : null}
          </li>
        )
      }
      return (
        <li key={`f:${node.file.path}`}>
          <FileRow
            file={node.file}
            label={node.name}
            style={indent}
            active={node.file.path === active}
            seen={viewed(node.file)}
            talk={talk.get(node.file.path) ?? 0}
            onPick={onPick}
          />
        </li>
      )
    })

  return (
    <nav className="dv-tree" aria-label="Changed files">
      <div className="dv-tree-search">
        <Icon name="search" />
        <input type="search" placeholder="Filter files" aria-label="Filter files" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      {shown.length ? <ul className="dv-tree-root">{render(shown, 0)}</ul> : <p className="faint dv-tree-empty">No file matches.</p>}
    </nav>
  )
}

/** A changed file in a list of them: its status, or a tick once viewed, its name, its comments and its size. */
export function FileRow({
  file,
  label,
  active,
  seen,
  talk,
  onPick,
  style,
  mark,
}: {
  file: DiffFile
  label: string
  active: boolean
  seen: boolean
  talk: number
  onPick: (path: string) => void
  style?: CSSProperties
  /** Shown in place of the file's status. */
  mark?: ReactNode
}) {
  return (
    <button
      type="button"
      className={`dv-tree-file${active ? ' active' : ''}${seen ? ' seen' : ''}`}
      style={style}
      title={file.path}
      aria-current={active ? 'location' : undefined}
      onClick={() => onPick(file.path)}
    >
      <span className={`dv-tree-status ${file.status}`}>{seen ? <Icon name="tick" /> : (mark ?? STATUS_MARK[file.status])}</span>
      <span className="dv-tree-label">{label}</span>
      {talk > 0 ? <span className="dv-tree-talk">{talk}</span> : null}
      <span className="dv-tree-stat">
        {file.additions > 0 ? <span className="add">+{formatCount(file.additions)}</span> : null}
        {file.deletions > 0 ? <span className="del">−{formatCount(file.deletions)}</span> : null}
      </span>
    </button>
  )
}
