/** One server-sent event. `event` is `message` when the stream names none. */
export type ServerEvent = { event: string; data: string }

/**
 * Reads server-sent events from text as it arrives, in pieces cut anywhere, even inside a line. Follows the
 * format as browsers read it: lines end in \n, \r\n or \r, a blank line ends an event, a line starting with a
 * colon is a comment, and an event with no data is dropped.
 */
export function createSseParser(onEvent: (event: ServerEvent) => void): { push(text: string): void } {
  let pending = ''
  let event = ''
  let data: string[] = []

  function line(text: string) {
    if (text === '') {
      if (data.length > 0) onEvent({ event: event || 'message', data: data.join('\n') })
      event = ''
      data = []
      return
    }
    if (text.startsWith(':')) return
    const colon = text.indexOf(':')
    const field = colon === -1 ? text : text.slice(0, colon)
    let value = colon === -1 ? '' : text.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }

  return {
    push(text) {
      pending += text
      for (;;) {
        const end = pending.search(/\r\n|\r|\n/)
        if (end === -1) return
        // A \r at the very end may be the first half of a \r\n still to come.
        if (pending[end] === '\r' && end === pending.length - 1) return
        const width = pending.startsWith('\r\n', end) ? 2 : 1
        line(pending.slice(0, end))
        pending = pending.slice(end + width)
      }
    },
  }
}
