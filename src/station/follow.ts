import { open } from 'node:fs/promises'

const CHUNK = 1024 * 1024

/** Takes in a file's lines in order. Only a line holding one of `marks` is parsed. */
export type LineReader = { marks: string[]; line(entry: unknown): void }

/**
 * Reads a file of JSON lines on from where the last read stopped, since a transcript grows to tens of megabytes.
 * `begin` makes the reader, and makes another when the file has been written afresh.
 */
export function followLines(file: string, begin: () => LineReader): { read(): Promise<void> } {
  let offset = 0
  let rest = Buffer.alloc(0)
  let reader = begin()

  function take(line: Buffer) {
    if (!reader.marks.some((mark) => line.includes(mark))) return
    let entry: unknown
    try {
      entry = JSON.parse(line.toString('utf8'))
    } catch {
      return
    }
    reader.line(entry)
  }

  return {
    async read() {
      const handle = await open(file, 'r')
      try {
        const { size } = await handle.stat()
        // Shorter than before, so it was written afresh.
        if (size < offset) {
          offset = 0
          rest = Buffer.alloc(0)
          reader = begin()
        }
        while (offset < size) {
          const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(Math.min(CHUNK, size - offset)), 0, undefined, offset)
          if (bytesRead === 0) break
          offset += bytesRead
          const text = rest.length > 0 ? Buffer.concat([rest, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead)
          let start = 0
          for (let end = text.indexOf(10); end !== -1; end = text.indexOf(10, start)) {
            take(text.subarray(start, end))
            start = end + 1
          }
          // Copied, so that the start of a line does not hold on to the whole chunk.
          rest = Buffer.from(text.subarray(start))
        }
      } finally {
        await handle.close()
      }
    },
  }
}
