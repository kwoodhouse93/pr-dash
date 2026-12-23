/**
 * JSON-RPC over a WebSocket on a Unix socket, which is how Codex's server is spoken to. Node's own WebSocket cannot
 * open a Unix socket, and the station carries no packages, so the little of the protocol this needs is here.
 */
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import type { Duplex } from 'node:stream'

const TEXT = 1
const CLOSE = 8
const PING = 9
const PONG = 10
/** More than a list of sessions comes to; past it something is wrong. */
const MAX_BYTES = 32 * 1024 * 1024

/** The server answered, and turned the call down. Any other failure leaves it unknown whether the call was heard. */
export class CallRefused extends Error {}

/** A frame from a client, which has to be masked. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const size = payload.length
  const head = size < 126 ? Buffer.alloc(2) : size < 65_536 ? Buffer.alloc(4) : Buffer.alloc(10)
  head[0] = 0x80 | opcode
  if (head.length === 2) head[1] = 0x80 | size
  else if (head.length === 4) {
    head[1] = 0x80 | 126
    head.writeUInt16BE(size, 2)
  } else {
    head[1] = 0x80 | 127
    head.writeBigUInt64BE(BigInt(size), 2)
  }
  const mask = randomBytes(4)
  return Buffer.concat([head, mask, payload.map((byte, at) => byte ^ mask[at % 4]!)])
}

/** Puts messages back together from pieces cut anywhere, and from frames that hold a part of one. */
export function createFrameReader(onMessage: (opcode: number, payload: Buffer) => void): (chunk: Buffer) => void {
  let waiting: Buffer = Buffer.alloc(0)
  let parts: Buffer[] = []
  let partsOpcode = 0
  return (chunk) => {
    waiting = Buffer.concat([waiting, chunk])
    for (;;) {
      if (waiting.length < 2) return
      const short = waiting[1]! & 0x7f
      const start = short === 126 ? 4 : short === 127 ? 10 : 2
      if (waiting.length < start) return
      const size = short === 126 ? waiting.readUInt16BE(2) : short === 127 ? Number(waiting.readBigUInt64BE(2)) : short
      if (size > MAX_BYTES) throw new Error('The answer is too long.')
      if (waiting.length < start + size) return
      const opcode = waiting[0]! & 0x0f
      const last = (waiting[0]! & 0x80) !== 0
      const payload = waiting.subarray(start, start + size)
      waiting = waiting.subarray(start + size)
      if (opcode >= CLOSE) {
        onMessage(opcode, payload)
        continue
      }
      if (opcode !== 0) partsOpcode = opcode
      parts.push(payload)
      if (!last) continue
      const whole = Buffer.concat(parts)
      parts = []
      onMessage(partsOpcode, whole)
    }
  }
}

/** Opens the socket, hands `use` a way to call methods on it, and closes it once `use` is done or `timeoutMs` has passed. */
export function callOverSocket<T>(
  socketPath: string,
  timeoutMs: number,
  use: (call: (method: string, params: object) => Promise<unknown>) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let stream: Duplex | null = null
    const calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
    const opening = request({
      socketPath,
      path: '/',
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64') },
    })
    const timer = setTimeout(() => finish(() => reject(new Error('The server did not answer in time.'))), timeoutMs)
    function finish(settle: () => void) {
      clearTimeout(timer)
      settle()
      opening.destroy()
      stream?.destroy()
    }
    const fail = (error: Error) => finish(() => reject(error))

    opening.on('error', fail)
    opening.on('response', (response) => fail(new Error(`The server answered ${response.statusCode}.`)))
    opening.on('upgrade', (_response, socket: Duplex, head) => {
      stream = socket
      let nextId = 1
      const read = createFrameReader((opcode, payload) => {
        if (opcode === PING) socket.write(encodeFrame(PONG, payload))
        else if (opcode === CLOSE) fail(new Error('The server closed the connection.'))
        else if (opcode === TEXT) {
          const message = JSON.parse(payload.toString('utf8')) as { id?: unknown; method?: unknown; result?: unknown; error?: { message?: string } }
          // Whatever has a method is the server's own notice or request, and none of those is for this reader.
          const call = message.method === undefined && typeof message.id === 'number' ? calls.get(message.id) : undefined
          if (!call) return
          calls.delete(message.id as number)
          if (message.error) call.reject(new CallRefused(message.error.message ?? 'The server refused.'))
          else call.resolve(message.result)
        }
      })
      const onData = (chunk: Buffer) => {
        try {
          read(chunk)
        } catch (error) {
          fail(error as Error)
        }
      }
      socket.on('error', fail)
      socket.on('close', () => fail(new Error('The server closed the connection.')))
      socket.on('data', onData)
      if (head.length > 0) onData(head)
      use(
        (method, params) =>
          new Promise((resolveCall, rejectCall) => {
            const id = nextId++
            calls.set(id, { resolve: resolveCall, reject: rejectCall })
            socket.write(encodeFrame(TEXT, Buffer.from(JSON.stringify({ id, method, params }))))
          }),
      ).then((value) => finish(() => resolve(value)), fail)
    })
    opening.end()
  })
}
