/**
 * The heavy commands agents wait on: builds, tests, linting and the like. Only what kind of work a command was is
 * kept, never its words.
 */
import type { Job } from '../shared/machines.ts'

/** Shorter ones are over before they can hold anything up. */
const SHORTEST_MS = 3000
/** Commands a transcript is waited on for. One cut off never ends, and must not be waited on for ever. */
const MOST_WAITED = 40

/** The first that fits any part of a command names it, so the heavier come first. */
const KINDS: [kind: string, starts: RegExp][] = [
  ['Browser tests', /^(playwright|cypress)\b|^run (test:)?(e2e|playwright)/],
  ['Go tests', /^go test\b|^gotestsum\b/],
  ['Go lint', /^golangci-lint\b/],
  ['Go build', /^go (build|vet|generate|install)\b/],
  ['Rust', /^cargo (build|test|check|clippy|nextest)\b/],
  ['Java', /^(gradle|gradlew|mvn|mvnw)\b/],
  ['Python tests', /^(pytest|tox)\b|^python3? -m pytest\b/],
  ['JS tests', /^(vitest|jest)\b|^(run )?test\b|^run test:/],
  ['Typecheck', /^(tsc|tsgo|vue-tsc)\b|^run (typecheck|type-check|check-types|types|tsc)\b/],
  ['JS checks', /^run checks?\b/],
  ['JS build', /^(vite|next|webpack|turbo|esbuild|rollup) .*\bbuild\b|^run build/],
  ['JS lint', /^(eslint|biome|oxlint|prettier)\b|^run (lint|format)/],
  ['Install', /^(install|ci|i|add)\b/],
  ['Docker build', /^docker (compose )?.*\bbuild\b/],
  ['Test task', /^(make|just|task) (\S*[:-])?tests?\b/],
  ['Lint task', /^(make|just|task) (\S*[:-])?lint\b/],
  ['Build task', /^(make|just|task) (\S*[:-])?build\b/],
  ['Other task', /^(make|just|task)\b/],
]

/** Words before a command that only say how to run it. */
const RUNNERS =
  /^(\w+=\S*|time|nice|env|exec|command|sudo|then|do|else|if|!|\{|timeout( -\S+)* \S+|npx( -\S+)*|bunx|uv run|poetry run|(pnpm|yarn) (exec|dlx)) +/
/** A package manager, with what tells it where to work. Its script or command is what is left. */
const MANAGERS = /^(npm|pnpm|yarn|bun)(?: (?:-C|--dir|--prefix|--filter|-F|--workspace|-w)[ =]\S+| --?[\w-]+)* +/
/** Commands of a package manager that are not one of the package's scripts. */
const OWN = /^(run|test|install|ci|i|add|exec)\b/

/** A command that also does one of these takes as long as it was told to, or until it is stopped. */
const LASTING = /^(sleep|while|until|watch|tail -\S*[fF])\b|^run (dev|start|serve|preview)\b|^go run\b|--watch\b/

/** What sort of work a shell command is, or null when it is not a heavy one. */
export function jobKind(command: string): string | null {
  // What is quoted or fed in is text for the command, not another command.
  const bare = command
    .replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?(\n\s*\2\b|$)/g, ' ')
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'x')
    .replace(/\\\n/g, ' ')
  const parts = bare.split(/[;&|\n()]+/).map((part) => {
    let left = part.trim()
    for (let before = ''; before !== left; ) {
      before = left
      left = left.replace(RUNNERS, '')
    }
    const managed = left.replace(MANAGERS, '')
    if (managed !== left) return OWN.test(managed) ? managed.replace(/^run (-\S+ )*/, 'run ').replace(/^exec /, '') : `run ${managed}`
    // A program by its path is that program.
    return left.replace(/^\S*\//, '')
  })
  if (parts.some((part) => LASTING.test(part))) return null
  return KINDS.find(([, starts]) => parts.some((part) => starts.test(part)))?.[0] ?? null
}

/** A finished command as a job, or null when it is not one. */
export function jobOf(command: string, from: number, to: number, about: Pick<Job, 'session' | 'project'>): Job | null {
  if (!(to - from >= SHORTEST_MS)) return null
  const kind = jobKind(command)
  return kind ? { at: from, ms: Math.round(to - from), kind, ...about } : null
}

type Waited = { command: string; at: number; project: string | null; background: boolean }

/**
 * Times the commands of one Claude Code transcript. It runs those of one reply one after another, so each starts no
 * sooner than the one before it ended. Time spent waiting for permission cannot be told from time spent running.
 * `marks` are the ids whose next line is wanted.
 */
export function claudeJobs(session: string, onJob: (job: Job) => void, marks: string[]) {
  const waited = new Map<string, Waited>()
  let free = 0

  function drop(id: string) {
    waited.delete(id)
    marks.splice(marks.indexOf(id), 1)
  }

  function end(id: string, { command, at, project }: Waited, to: number) {
    drop(id)
    const job = jobOf(command, at, to, { session, project })
    if (job) onJob(job)
  }

  return {
    asked(id: string, command: string, at: number, project: string | null) {
      if (waited.has(id)) return
      const [oldest] = waited.size >= MOST_WAITED ? waited.keys() : []
      if (oldest) drop(oldest)
      waited.set(id, { command, at, project, background: false })
      marks.push(id)
    },
    /** A result, with whether it only says that the command went on in the background, or that it never ran. */
    answered(id: string, at: number, how: 'done' | 'background' | 'refused') {
      const known = waited.get(id)
      if (!known || known.background) return
      known.at = Math.max(known.at, free)
      free = Math.max(free, at)
      if (how === 'refused') drop(id)
      else if (how === 'background') known.background = true
      else end(id, known, at)
    },
    /** Something was said of the end of commands in the background. */
    told(words: string, at: number) {
      for (const [id, known] of waited) if (known.background && words.includes(`<tool-use-id>${id}<`)) end(id, known, at)
    },
  }
}
