import type { ChangeTags } from '../../src/shared/changes.ts'

/** Stands in for the browser's EventSource, which the test page does not have. A test opens it and says things through it. */
export class FakeEventSource {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  static made: FakeEventSource[] = []

  static get last(): FakeEventSource {
    return FakeEventSource.made[FakeEventSource.made.length - 1]!
  }

  readyState = FakeEventSource.CONNECTING
  onmessage: ((event: { data: string }) => void) | null = null
  private named = new Map<string, ((event: { type: string; data: string }) => void)[]>()

  constructor(readonly url: string) {
    FakeEventSource.made.push(this)
  }

  say(tags: ChangeTags) {
    this.readyState = FakeEventSource.OPEN
    this.onmessage?.({ data: JSON.stringify(tags) })
  }

  addEventListener(type: string, listener: (event: { type: string; data: string }) => void) {
    this.named.set(type, [...(this.named.get(type) ?? []), listener])
  }

  /** Sends a named event, as `event: <type>` does. */
  emit(type: string, data: unknown) {
    this.readyState = FakeEventSource.OPEN
    for (const listener of this.named.get(type) ?? []) listener({ type, data: JSON.stringify(data) })
  }

  close() {
    this.readyState = FakeEventSource.CLOSED
  }
}
