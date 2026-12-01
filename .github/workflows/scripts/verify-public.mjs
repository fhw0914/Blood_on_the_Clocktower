import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'

const page = new URL(process.env.PAGES_URL)
const api = (process.env.VITE_API_BASE_URL || '').replace(/\/+$/, '')
const expectedEntry = process.env.EXPECTED_ENTRY

async function checkPage(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) })
  assert.equal(response.status, 200, 'Published page did not load')
  const html = await response.text()
  const entry = html.match(/<script\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1]
  assert.ok(entry, 'Published page is missing an application script')
  if (expectedEntry) assert.equal(entry, expectedEntry, 'Waiting for the new build to reach Pages')
  const asset = new URL(entry, response.url)
  assert.equal(asset.origin, page.origin)
  const js = await fetch(asset, { signal: AbortSignal.timeout(10000) })
  assert.equal(js.status, 200, 'Released JavaScript did not load')
  assert.match(js.headers.get('content-type') || '', /javascript/i, 'Unexpected MIME type for the entry')
}

async function request(path, { token, body } = {}) {
  const headers = { Origin: page.origin }
  if (token) headers.Authorization = 'Bearer ' + token
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(api + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  })
  if (!response.ok) throw Error('API returned HTTP ' + response.status)
  assert.equal(response.headers.get('access-control-allow-origin'), page.origin, 'Pages origin must be accepted by the API')
  return response.json()
}

async function command(session, command) {
  const path = '/rooms/' + session.code
  const { view } = await request(path, { token: session.token })
  return request(path + '/commands', {
    token: session.token,
    body: { gameId: view.gameId, version: view.version, actionId: randomUUID(), command }
  })
}

async function listen(session) {
  const path = '/rooms/' + session.code
  const { ticket } = await request(path + '/ticket', { token: session.token, body: {} })
  const url = new URL(api + path + '/ws')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('ticket', ticket)
  const socket = new WebSocket(url, { headers: { Origin: page.origin } })
  let view
  let failed = false
  socket.addEventListener('error', () => { failed = true })
  socket.addEventListener('close', () => { failed = true })
  socket.addEventListener('message', event => {
    try {
      const data = JSON.parse(event.data)
      if (data.view) view = data.view
    } catch {
      failed = true
    }
  })
  return {
    close() { socket.close() },
    async waitFor(predicate) {
      const deadline = Date.now() + 12000
      while (!view || !predicate(view)) {
        if (failed || Date.now() >= deadline) throw Error('Expected live update did not arrive over WSS')
        await pause(50)
      }
    }
  }
}

async function verifyRoom() {
  const health = await request('/health')
  assert.equal(health.ok, true)
  const host = await request('/rooms', { body: { name: 'Release host' } })
  const sockets = []
  try {
    const player = await request('/rooms/' + host.code + '/join', { body: { name: 'Release guest' } })
    assert.notEqual(player.id, host.id)
    assert.notEqual(player.token, host.token)
    await checkPage(new URL('#/room/' + host.code, page))
    for (const session of [host, player]) {
      const subscription = await listen(session)
      sockets.push(subscription)
      await subscription.waitFor(view => view.me === session.id)
    }
    const text = 'Connection check ' + randomUUID()
    await command(player, { type: 'chat', to: null, text })
    await Promise.all(sockets.map(subscription =>
      subscription.waitFor(view => view.messages.some(message => message.from === player.id && message.text === text))
    ))
    console.log('Verified independent host and guest sessions, two WebSocket connections, and a synchronized message.')
  } finally {
    try {
      await command(host, { type: 'close' })
    } finally {
      for (const subscription of sockets) subscription.close()
    }
  }
}

for (let attempt = 1; ; attempt++) {
  try {
    await checkPage(page)
    break
  } catch (error) {
    if (attempt === 12) throw error
    await pause(2500)
  }
}
console.log('Verified the live Pages HTML and JavaScript entry at ' + page.href)
if (api) await verifyRoom()
else console.log('The interface is deployed. Live-room verification was skipped because no public API is configured.')
