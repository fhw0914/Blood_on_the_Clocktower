import {applyCommand, createRoom, joinRoom, projectRoom, type RoomCommand, type RoomState} from '../../../packages/shared/room'
import {digest, failure, HttpError, json, randomSecret} from './http'
import type {Env, RoomContext, RoomSocket, Sql} from './platform'

type Session = {id: string; hash: string}
type Clock = {offline: number | null; finished: number | null}
const minute = 60_000
const hour = 60 * minute

function hours(value: string | undefined, fallback: number) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export class Room {
  private readonly sql: Sql
  private readonly idle: number
  private readonly finished: number

  constructor(private readonly ctx: RoomContext, env: Env) {
    this.sql = ctx.storage.sql
    this.idle = hours(env.IDLE_HOURS, 48) * hour
    this.finished = hours(env.FINISHED_HOURS, 24) * hour
  }

  private exists() {
    return this.sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room'").toArray().length > 0
  }

  private initialize() {
    this.sql.exec('CREATE TABLE room (id INTEGER PRIMARY KEY CHECK(id=1), offline INTEGER, finished INTEGER)')
    this.sql.exec('INSERT INTO room VALUES(1, ?, NULL)', Date.now())
    this.sql.exec('CREATE TABLE pieces (seq INTEGER PRIMARY KEY, data TEXT NOT NULL)')
    this.sql.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL)')
    this.sql.exec('CREATE TABLE tickets (hash TEXT PRIMARY KEY, id TEXT NOT NULL, expires INTEGER NOT NULL)')
    this.sql.exec('CREATE TABLE receipts (game TEXT, id TEXT, action TEXT, signature TEXT, PRIMARY KEY(game,id,action))')
    this.sql.exec('CREATE TABLE limits (id TEXT, bucket TEXT, start INTEGER, count INTEGER, PRIMARY KEY(id,bucket))')
  }

  private load(): RoomState {
    const chunks = this.sql.exec<{data: string}>('SELECT data FROM pieces ORDER BY seq').toArray()
    return JSON.parse(chunks.map(chunk => chunk.data).join('')) as RoomState
  }

  // Split variable-size chat/card history below SQLite's per-row limit.
  private save(state: RoomState) {
    const raw = JSON.stringify(state)
    let start = 0
    let seq = 0
    while (start < raw.length) {
      let end = Math.min(raw.length, start + 60_000)
      const last = raw.charCodeAt(end - 1)
      if (end < raw.length && last >= 0xd800 && last <= 0xdbff) end--
      this.sql.exec('INSERT INTO pieces VALUES(?, ?) ON CONFLICT(seq) DO UPDATE SET data=excluded.data WHERE data<>excluded.data', seq, raw.slice(start, end))
      start = end
      seq++
    }
    this.sql.exec('DELETE FROM pieces WHERE seq >= ?', seq)
    const finished = state.endedAt ?? (state.closed ? state.updatedAt : null)
    this.sql.exec('UPDATE room SET finished=? WHERE id=1', finished)
  }

  private clock(): Clock {
    return this.sql.exec<Clock>('SELECT offline, finished FROM room WHERE id=1').toArray()[0]
  }

  private deadline(clock: Clock) {
    return Math.min(
      clock.offline === null ? Infinity : clock.offline + this.idle,
      clock.finished === null ? Infinity : clock.finished + this.finished,
    )
  }

  private schedule() {
    const deadline = this.deadline(this.clock())
    // A watchdog also detects a network disconnect for which the peer sent no event.
    return this.ctx.storage.setAlarm(Number.isFinite(deadline) ? deadline : Date.now() + this.idle)
  }

  private hasState() {
    return this.sql.exec('SELECT 1 FROM pieces LIMIT 1').toArray().length > 0
  }

  private checkExpiry() {
    if (!this.exists() || this.deadline(this.clock()) <= Date.now()) throw new HttpError(404, 'room_not_found')
    if (!this.hasState()) throw new HttpError(410, 'room_closed')
  }

  private session(hash: string): Session {
    const [session] = this.sql.exec<Session>('SELECT id,hash FROM sessions WHERE hash=?', hash).toArray()
    if (!session) throw new HttpError(401, 'unauthorized')
    return session
  }

  private bump(id: string, bucket: string, windowMs: number, max: number) {
    const start = Math.floor(Date.now() / windowMs)
    const [count] = this.sql.exec<{count: number}>(`
      INSERT INTO limits VALUES(?,?,?,1) ON CONFLICT(id,bucket) DO UPDATE SET
        count=CASE WHEN start=excluded.start THEN count+1 ELSE 1 END, start=excluded.start
      RETURNING count`, id, bucket, start).toArray()
    if (count.count > max) throw new HttpError(429, 'rate_limited')
  }

  private sockets(exclude?: RoomSocket) {
    const members = new Map(this.sql.exec<Session>('SELECT id, hash FROM sessions').toArray().map(session => [session.id, session.hash]))
    const live: Array<{ws: RoomSocket; id: string}> = []
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude || ws.readyState !== 1) continue
      const attachment = ws.deserializeAttachment() as Session | null
      if (!attachment || members.get(attachment.id) !== attachment.hash) {
        this.closeSocket(ws, 4001, 'Session revoked')
      } else {
        live.push({ws, id: attachment.id})
      }
    }
    return live
  }

  private closeSocket(ws: RoomSocket, code?: number, reason?: string) {
    try { ws.close(code, reason) } catch { /* May already be closed. */ }
  }

  private broadcast(state: RoomState, exclude?: RoomSocket) {
    const live = this.sockets(exclude)
    const online = [...new Set(live.map(socket => socket.id))]
    const snapshots = new Map<string, string>()
    for (const {ws, id} of live) {
      const snapshot = snapshots.get(id) ?? JSON.stringify({view: projectRoom(state, id, online)})
      snapshots.set(id, snapshot)
      try { ws.send(snapshot) } catch { this.closeSocket(ws, 1011, 'Reconnect') }
    }
    return online
  }

  private view(state: RoomState, id: string) {
    return projectRoom(state, id, this.sockets().map(socket => socket.id))
  }

  private updatePresence(exclude?: RoomSocket) {
    const offline = this.sockets(exclude).length === 0
    this.sql.exec('UPDATE room SET offline=CASE WHEN ?=1 THEN COALESCE(offline,?) ELSE NULL END WHERE id=1', offline ? 1 : 0, Date.now())
  }

  async fetch(request: Request): Promise<Response> {
    try { return await this.dispatch(request) } catch (error) { return failure(error) }
  }

  private async dispatch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const [, code, action] = url.pathname.split('/')
    const body = request.method === 'POST' ? await request.json() as Record<string, unknown> : {}
    if (action === 'create' || action === 'join') {
      const token = randomSecret()
      const hash = await digest(token)
      const id = crypto.randomUUID()
      if (typeof body.name !== 'string') throw new HttpError(400, 'invalid_name')
      const name = body.name
      const state = this.ctx.storage.transactionSync(() => {
        let updated: RoomState
        if (action === 'create') {
          if (this.exists()) throw new HttpError(409, 'code_in_use')
          updated = createRoom(code, id, name)
          this.initialize()
        } else {
          this.checkExpiry()
          updated = joinRoom(this.load(), id, name)
        }
        this.save(updated)
        this.sql.exec('INSERT INTO sessions VALUES(?,?)', id, hash)
        return updated
      })
      // Send the same revision to existing seats before awaiting any other work.
      const online = this.broadcast(state)
      const view = projectRoom(state, id, online)
      if (action === 'create') await this.schedule()
      return json({code, id, token, view}, 201)
    }

    if (action === 'ws') {
      const ticket = url.searchParams.get('ticket') || ''
      if (!/^[a-f0-9]{64}$/.test(ticket)) throw new HttpError(401, 'invalid_ticket')
      return this.openSocket(await digest(ticket))
    }
    const token = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get('Authorization') || '')?.[1]
    if (!token) throw new HttpError(401, 'unauthorized')
    // Crypto is asynchronous. Resolve digests BEFORE inspecting mutable room state.
    const issued = action === 'ticket' || action === 'recover' ? randomSecret() : null
    const [hash, nextHash, signature] = await Promise.all([
      digest(token),
      issued ? digest(issued) : null,
      action === 'commands' ? digest(JSON.stringify(body.command) ?? '') : null,
    ])
    this.checkExpiry()
    const actor = this.session(hash)
    if (action === 'snapshot') return json({view: this.view(this.load(), actor.id)})
    if (action === 'commands') return this.command(actor, body, signature!)
    if (action === 'ticket') {
      this.bump(actor.id, 'ticket', minute, 40)
      this.sql.exec('DELETE FROM tickets WHERE expires <= ?', Date.now())
      this.sql.exec('INSERT INTO tickets VALUES(?,?,?)', nextHash, actor.id, Date.now() + 30_000)
      return json({ticket: issued})
    }
    if (action === 'recover') {
      this.bump(actor.id, 'recover', minute, 6)
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('UPDATE sessions SET hash=? WHERE id=?', nextHash, actor.id)
        this.sql.exec('DELETE FROM tickets WHERE id=?', actor.id)
      })
      const state = this.load()
      const online = this.broadcast(state)
      this.updatePresence()
      const view = projectRoom(state, actor.id, online)
      await this.schedule()
      return json({code, id: actor.id, token: issued, view})
    }
    throw new HttpError(404, 'route_not_found')
  }

  private async command(actor: Session, body: Record<string, unknown>, signature: string): Promise<Response> {
    const {gameId, actionId, version, command} = body
    if (typeof gameId !== 'string' || typeof actionId !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(actionId)
      || !Number.isSafeInteger(version) || typeof command !== 'object' || !command || Array.isArray(command)) {
      throw new HttpError(400, 'invalid_command')
    }
    this.bump(actor.id, 'command', minute, 150)
    const current = this.load()
    if (gameId !== current.gameId) throw new HttpError(409, 'stale_game')
    const [receipt] = this.sql.exec<{signature: string}>('SELECT signature FROM receipts WHERE game=? AND id=? AND action=?', gameId, actor.id, actionId).toArray()
    if (receipt) {
      if (receipt.signature !== signature) throw new HttpError(409, 'action_id_used')
      return json({view: this.view(current, actor.id)})
    }
    if (version !== current.version) throw new HttpError(409, 'stale_version')
    const cmd = command as RoomCommand
    if (cmd.type === 'chat') this.bump(actor.id, 'chat', 10_000, 12)
    const state = applyCommand(current, actor.id, cmd)
    if (state.closed) return this.closeRoom(state, actor.id)
    this.ctx.storage.transactionSync(() => {
      this.save(state)
      this.sql.exec('INSERT INTO receipts VALUES(?,?,?,?)', gameId, actor.id, actionId, signature)
      if (state.gameId !== current.gameId) {
        this.sql.exec('DELETE FROM receipts WHERE game<>?', state.gameId)
        this.sql.exec('DELETE FROM tickets')
      }
      if (cmd.type === 'remove') {
        this.sql.exec('DELETE FROM sessions WHERE id=?', cmd.id)
        this.sql.exec('DELETE FROM tickets WHERE id=?', cmd.id)
        this.sql.exec('DELETE FROM limits WHERE id=?', cmd.id)
      }
    })
    const online = this.broadcast(state)
    const view = projectRoom(state, actor.id, online)
    if (state.endedAt !== current.endedAt || cmd.type === 'remove') {
      this.updatePresence()
      await this.schedule()
    }
    return json({view})
  }

  private async closeRoom(state: RoomState, actor: string): Promise<Response> {
    const live = this.sockets()
    const closedAt = Date.now()
    // An empty pieces table is a closed-room tombstone. No seat can recover private
    // history or re-use a ticket, even if its expiry lies after the closure time.
    this.ctx.storage.transactionSync(() => {
      for (const table of ['pieces', 'sessions', 'tickets', 'receipts', 'limits']) {
        this.sql.exec('DELETE FROM ' + table)
      }
      this.sql.exec('UPDATE room SET offline=?,finished=? WHERE id=1', closedAt, closedAt)
    })
    for (const {ws, id} of live) {
      try { ws.send(JSON.stringify({view: projectRoom(state, id, [])})) } catch { /* Peer disconnected. */ }
      this.closeSocket(ws, 4004, 'Room closed')
    }
    await this.schedule()
    return json({view: projectRoom(state, actor, [])})
  }

  private async openSocket(hash: string): Promise<Response> {
    this.checkExpiry()
    const [ticket] = this.sql.exec<Session>(`SELECT sessions.id AS id,sessions.hash AS hash FROM tickets
      JOIN sessions ON sessions.id=tickets.id WHERE tickets.hash=? AND tickets.expires>?`, hash, Date.now()).toArray()
    if (!ticket) throw new HttpError(401, 'invalid_ticket')
    this.sql.exec('DELETE FROM tickets WHERE hash=?', hash)
    if (this.sockets().filter(socket => socket.id === ticket.id).length >= 4) throw new HttpError(429, 'too_many_connections')
    const {0: client, 1: server} = new WebSocketPair()
    this.ctx.acceptWebSocket(server, [ticket.id])
    server.serializeAttachment(ticket)
    this.broadcast(this.load())
    this.updatePresence()
    await this.schedule()
    return new Response(null, {status: 101, webSocket: client} as ResponseInit)
  }

  webSocketMessage(ws: RoomSocket) {
    // Commands go through versioned HTTP requests. Connections only receive views.
    this.closeSocket(ws, 1008, 'Use the command endpoint')
  }

  async webSocketClose(ws: RoomSocket, code: number, reason: string) {
    // A peer may send a close frame without a code. Never put a reserved
    // sentinel code on the wire.
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      this.closeSocket(ws, code, reason)
    } else if (code !== 1006) {
      this.closeSocket(ws)
    }
    await this.disconnected(ws)
  }

  async webSocketError(ws: RoomSocket) {
    this.closeSocket(ws, 1011, 'Reconnect')
    await this.disconnected(ws)
  }

  private async disconnected(ws: RoomSocket) {
    if (!this.exists() || !this.hasState()) return
    this.updatePresence(ws)
    this.broadcast(this.load(), ws)
    await this.schedule()
  }

  async alarm() {
    if (!this.exists()) return
    this.updatePresence()
    if (this.deadline(this.clock()) > Date.now()) {
      await this.schedule()
      return
    }
    for (const ws of this.ctx.getWebSockets()) this.closeSocket(ws, 4004, 'Room expired')
    await this.ctx.storage.deleteAll()
  }
}
