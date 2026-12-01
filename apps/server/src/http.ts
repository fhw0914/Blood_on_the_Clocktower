import { RoomError } from '../../../packages/shared/room'

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

export function json(value: unknown, status = 200): Response {
  return Response.json(value, {status, headers: {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}})
}

export function failure(error: unknown): Response {
  if (error instanceof HttpError) return json({error: error.code}, error.status)
  if (error instanceof RoomError) {
    const status = /forbidden|host_only/i.test(error.code) ? 403 : 400
    return json({error: error.code}, status)
  }
  // A support reference is safe to share. Never log request bodies, private views or tickets.
  const reference = crypto.randomUUID()
  console.error('Room service failure', reference, error instanceof Error ? error.name : 'UnknownError')
  return json({error: 'service_error', reference}, 500)
}

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  // One deal can contain 15 user-written cards, including multibyte text.
  const limit = 128 * 1024
  if (Number(request.headers.get('content-length')) > limit) throw new HttpError(413, 'payload_too_large')
  if (!request.body) return {}
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new HttpError(415, 'json_required')
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', {fatal: true})
  let size = 0
  let text = ''
  try {
    for (;;) {
      const {value, done} = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) {
        await reader.cancel()
        throw new HttpError(413, 'payload_too_large')
      }
      text += decoder.decode(value, {stream: true})
    }
    const data: unknown = JSON.parse(text + decoder.decode())
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('object')
    return data as Record<string, unknown>
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'invalid_json')
  } finally { reader.releaseLock() }
}

export function randomSecret(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)))
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return hex(new Uint8Array(bytes))
}
