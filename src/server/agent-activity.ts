import { firstLine } from '../shared/agents.ts'
import type { StepKind } from '../shared/transcript.ts'
import type { AgentActivity, AgentSession } from '../shared/types.ts'

/** The most of a note that is kept. A note is a sentence; anything longer is the agent's answer, not a note. */
const NOTE_CHARS = 200
const DOING_CHARS = 80

/** A note from the agent's newest message, or null when it said nothing worth showing. */
export function activityNote(text: string | null | undefined): string | null {
  const line = text ? firstLine(text) : ''
  return line ? clip(line, NOTE_CHARS) : null
}

/** The session with its activity: kept while it runs, and cleared once it stops, since it is only progress. */
export function withActivity(session: AgentSession, activity: AgentActivity | null): AgentSession {
  // A waiting agent's question is already its reply, so it is not repeated as progress.
  if (session.status !== 'running' && session.status !== 'creating') return session.activity ? { ...session, activity: null } : session
  return { ...session, activity: activity && (activity.note || activity.doing) ? activity : null }
}

/** One item of a T3 Code thread, as its `activity` read gives it. */
export type T3ActivityItem = {
  position?: number
  type?: string
  runId?: string | null
  title?: string | null
  text?: string | null
  /** What a command is for, in the agent's words. */
  commandDescription?: string | null
}

/** The run's newest note, and what it has done since, from a T3 Code thread's newest items. */
export function t3Activity(items: T3ActivityItem[], runId: string): AgentActivity {
  const newest = items.filter((item) => !item.runId || item.runId === runId).sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
  let doing: string | null = null
  for (const item of newest) {
    if (item.type === 'assistant_message') {
      const note = activityNote(item.text)
      if (note) return { note, doing }
      continue
    }
    // Only what came after the note is news. Anything older is what the note already said.
    doing ??= t3Doing(item)
  }
  return { note: null, doing }
}

/** A few words on what one item of a thread did, or null for an item that is not the agent at work. */
export function t3Doing(item: T3ActivityItem): string | null {
  const text = item.text ?? ''
  switch (item.type) {
    case 'command_execution':
      return item.commandDescription ? clip(item.commandDescription, DOING_CHARS) : commandDoing(text)
    case 'dynamic_tool':
    case 'mcp_tool_call': {
      // The read cuts long text short, so the fields are picked out one at a time, not parsed as a whole.
      const tool = field(text, 'toolName')
      return tool ? toolDoing(tool, (name) => field(text, name)) : null
    }
    case 'file_change':
      return 'Editing files'
    case 'reasoning':
      return 'Thinking'
    case 'web_search':
      return 'Searching the web'
    default:
      return null
  }
}

const TOOL_KINDS: Record<string, StepKind> = {
  bash: 'run',
  read: 'read',
  edit: 'edit',
  multiedit: 'edit',
  write: 'edit',
  notebookedit: 'edit',
  grep: 'search',
  glob: 'search',
  webfetch: 'search',
  websearch: 'search',
}

/** What sort of step an item of a thread was. */
export function stepKind(item: T3ActivityItem): StepKind {
  if (item.type === 'command_execution') return 'run'
  if (item.type === 'file_change') return 'edit'
  if (item.type === 'web_search') return 'search'
  return toolKind(field(item.text ?? '', 'toolName') ?? '')
}

export const toolKind = (tool: string): StepKind => TOOL_KINDS[tool.toLowerCase()] ?? 'other'

function commandDoing(text: string): string {
  const command = text
    .split('\n')[0]
    ?.replace(/^\$\s*/, '')
    .trim()
  return command ? `Running \`${clip(command, DOING_CHARS)}\`` : 'Running a command'
}

/** A few words on a tool call, from the tool's name and its input. Agents share these tools but not how they write their names. */
export function toolDoing(tool: string, input: (name: string) => string | null): string | null {
  const file = input('file_path') ?? input('filePath') ?? input('notebook_path') ?? input('path')
  const pattern = input('pattern') ?? input('query')
  switch (tool.toLowerCase()) {
    case 'bash':
      return commandDoing(input('command') ?? '')
    case 'read':
      return file ? `Reading ${fileName(file)}` : 'Reading a file'
    case 'edit':
    case 'multiedit':
    case 'write':
    case 'notebookedit':
      return file ? `Editing ${fileName(file)}` : 'Editing a file'
    case 'grep':
    case 'glob':
      return pattern ? `Searching for \`${clip(pattern, DOING_CHARS)}\`` : 'Searching the code'
    case 'webfetch':
    case 'websearch':
      return 'Searching the web'
    case 'agent':
    case 'task':
      return 'Handing work to a subagent'
    // Housekeeping, not progress.
    case 'toolsearch':
    case 'todowrite':
      return null
    default: {
      // An MCP tool is named `mcp__<server>__<tool>`.
      const name = tool.split('__').pop()!.replace(/_/g, ' ')
      return `Using ${clip(name, DOING_CHARS)}`
    }
  }
}

/** A string field of some JSON text, which may be cut short. */
function field(text: string, name: string): string | null {
  const match = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text)
  if (!match) return null
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    return match[1]!
  }
}

function fileName(file: string): string {
  return file.split('/').filter(Boolean).pop() ?? file
}

function clip(text: string, chars: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > chars ? `${line.slice(0, chars - 1)}…` : line
}
