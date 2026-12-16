type Held = { name: string; mode: LockMode; done: () => void }
type Waiting = { name: string; mode: LockMode; grant: () => void }

/** Stands in for the browser's Web Locks, which the test page does not have. */
export class FakeLocks {
  held: Held[] = []
  private waiting: Waiting[] = []

  request(name: string, options: { mode?: LockMode; signal?: AbortSignal }, hold: () => Promise<void>): Promise<void> {
    const mode = options.mode ?? 'exclusive'
    return new Promise((resolve, reject) => {
      const entry: Waiting = {
        name,
        mode,
        grant: () => {
          const held: Held = { name, mode, done: () => {} }
          this.held.push(held)
          void hold().then(() => {
            this.held = this.held.filter((item) => item !== held)
            resolve()
            this.next()
          })
        },
      }
      options.signal?.addEventListener('abort', () => {
        if (!this.waiting.includes(entry)) return
        this.waiting = this.waiting.filter((item) => item !== entry)
        reject(new Error('aborted'))
      })
      this.waiting.push(entry)
      this.next()
    })
  }

  async query() {
    return { held: this.held.map(({ name, mode }) => ({ name, mode })), pending: [] }
  }

  private next() {
    for (const entry of [...this.waiting]) {
      const blocked = this.held.some((held) => held.name === entry.name && (held.mode === 'exclusive' || entry.mode === 'exclusive'))
      if (blocked) continue
      this.waiting = this.waiting.filter((item) => item !== entry)
      entry.grant()
    }
  }
}
