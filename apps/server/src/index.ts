import {failure, HttpError, json, readBody} from './http'
import type {Env} from './platform'
export {Room} from './room-object'

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const roomRoute = /^\/rooms\/([23456789A-HJ-NP-Z]{6})(?:\/(join|commands|ticket|ws|recover))?$/

function roomCode(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), n => alphabet[n % alphabet.length]).join('')
}

function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get('origin')
  return origin === null || env.ALLOWED_ORIGINS.split(',').map(o => o.trim()).includes(origin)
}

function withCors(response: Response, request: Request): Response {
  if (response.status === 101) return response
  const updated = new Response(response.body, response)
  const origin = request.headers.get('origin')
  updated.headers.set('Vary', 'Origin')
  if (origin) updated.headers.set('Access-Control-Allow-Origin', origin)
  updated.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  updated.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
  return updated
}

async function route(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, {status: 204})
  const url = new URL(request.url)
  if (request.method === 'GET' && url.pathname === '/health') return json({ok: true, service: 'lantern-table-rooms'})
  const creating = url.pathname === '/rooms' && request.method === 'POST'
  const match = roomRoute.exec(url.pathname)
  if (!creating && !match) throw new HttpError(404, 'route_not_found')
  const action = creating ? 'create' : match?.[2] || 'snapshot'
  const method = action === 'snapshot' || action === 'ws' ? 'GET' : 'POST'
  if (request.method !== method) throw new HttpError(405, 'method_not_allowed')
  if (action === 'ws' && request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new HttpError(426, 'upgrade_required')

  if (creating || action === 'join') {
    const ip = request.headers.get('CF-Connecting-IP') || 'development'
    const rate = await env.ADMISSIONS.limit({key: 'lantern-table:' + action + ':' + ip})
    if (!rate.success) throw new HttpError(429, 'rate_limited')
  }
  // Validate and bound the body before forwarding it into Durable Object storage.
  const body = method === 'POST' ? JSON.stringify(await readBody(request)) : undefined
  const attempts = creating ? 4 : 1
  for (let attempt = 0; attempt < attempts; attempt++) {
    const code = creating ? roomCode() : match![1]
    const target = new URL('https://room.internal/' + code + '/' + action)
    if (action === 'ws') target.searchParams.set('ticket', url.searchParams.get('ticket') || '')
    const headers = new Headers()
    if (action === 'ws') {
      // Preserve negotiation headers when forwarding the upgrade.
      for (const key of ['Upgrade', 'Connection', 'Sec-WebSocket-Key', 'Sec-WebSocket-Version', 'Sec-WebSocket-Extensions']) {
        const value = request.headers.get(key)
        if (value) headers.set(key, value)
      }
    }
    const authorization = request.headers.get('Authorization')
    if (authorization) headers.set('Authorization', authorization)
    if (body) headers.set('Content-Type', 'application/json')
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code))
    const response = await stub.fetch(new Request(target, {method, body, headers}))
    if (!creating || response.status !== 409) return response
  }
  throw new HttpError(503, 'try_again')
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!originAllowed(request, env)) return json({error: 'origin_denied'}, 403)
    try { return withCors(await route(request, env), request) }
    catch (error) { return withCors(failure(error), request) }
  }
}
