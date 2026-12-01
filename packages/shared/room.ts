// Room state is server-private. Only RoomView may cross the connection boundary.
export interface Seat {
  id: string
  name: string
  ready: boolean
  status: string
}

export interface RoleCard {
  title: string
  text: string
}

export interface Assignment extends RoleCard {
  to: string
}

export interface Message {
  id: string
  at: number
  from: string
  to: string | null
  text: string
}

export interface InformationCard extends Assignment {
  id: string
  from: string
  at: number
}

export interface Prompt {
  id: string
  to: string
  text: string
  at: number
  answer: string | null
}

export interface AuditEntry {
  id: string
  kind: 'role' | 'status'
  at: number
  to: string
  text: string
  reason: string
}

interface Poll {
  id: string
  question: string
  open: boolean
  votes: Array<{ by: string; yes: boolean }>
}

export interface RoomState {
  code: string
  gameId: string
  version: number
  hostId: string
  hostName: string
  createdAt: number
  updatedAt: number
  players: Seat[]
  locked: boolean
  closed: boolean
  phase: string
  endedAt: number | null
  result: string | null
  assignments: Assignment[]
  messages: Message[]
  cards: InformationCard[]
  prompts: Prompt[]
  audit: AuditEntry[]
  poll: Poll | null
}

export interface RoomView {
  code: string
  gameId: string
  version: number
  me: string
  hostId: string
  hostName: string
  hostOnline: boolean
  players: Array<Seat & { online: boolean }>
  locked: boolean
  closed: boolean
  dealt: boolean
  phase: string
  endedAt: number | null
  result: string | null
  role: RoleCard | null
  assignments: Assignment[]
  messages: Message[]
  cards: InformationCard[]
  prompts: Prompt[]
  audit: AuditEntry[]
  poll: {
    id: string
    question: string
    open: boolean
    yes: number | null
    no: number | null
    myVote: boolean | null
  } | null
}

export type RoomCommand =
  | { type: 'ready'; ready: boolean }
  | { type: 'seat'; order: string[] }
  | { type: 'lock'; locked: boolean }
  | { type: 'remove'; id: string }
  | { type: 'chat'; to: string | null; text: string }
  | { type: 'deal'; cards: Array<RoleCard & { to?: string }> }
  | { type: 'phase'; name: string }
  | { type: 'card'; to: string; title: string; text: string }
  | { type: 'prompt'; to: string; text: string }
  | { type: 'answer'; id: string; text: string }
  | { type: 'status'; id: string; status: string; reason: string }
  | { type: 'correctRole'; to: string; title: string; text: string; reason: string }
  | { type: 'poll'; question: string }
  | { type: 'vote'; pollId: string; yes: boolean }
  | { type: 'closePoll'; pollId: string }
  | { type: 'end'; result: string }
  | { type: 'reset' }
  | { type: 'close' }

export class RoomError extends Error {
  readonly code: string

  constructor(code: string) {
    super(code)
    this.name = 'RoomError'
    this.code = code
  }
}

function requireRoom(condition: unknown, code: string): asserts condition {
  if (!condition) throw new RoomError(code)
}

function field(value: unknown, maximum: number, allowEmpty = false): string {
  requireRoom(typeof value === 'string', 'INVALID_TEXT')
  const trimmed = value.trim()
  requireRoom((allowEmpty || trimmed.length > 0) && trimmed.length <= maximum, 'INVALID_TEXT')
  // Allow tabs and line endings in messages but reject other ASCII controls.
  for (const char of trimmed) {
    const n = char.charCodeAt(0)
    requireRoom(n >= 32 ? n !== 127 : n === 9 || n === 10 || n === 13, 'INVALID_TEXT')
  }
  return trimmed
}

function label(value: unknown, maximum: number, allowEmpty = false): string {
  const text = field(value, maximum, allowEmpty)
  requireRoom(!/[\r\n\t]/u.test(text), 'INVALID_TEXT')
  return text
}

function seatById(state: RoomState, id: string): Seat {
  const seat = state.players.find(player => player.id === id)
  requireRoom(seat, 'UNKNOWN_SEAT')
  return seat
}

function requireMember(state: RoomState, actor: string) {
  requireRoom(actor === state.hostId || state.players.some(player => player.id === actor), 'NOT_MEMBER')
}

function requireLobby(state: RoomState) {
  requireRoom(!state.assignments.length, 'LOBBY_ONLY')
}

function requireGame(state: RoomState) {
  requireRoom(state.assignments.length > 0, 'DEAL_REQUIRED')
  requireRoom(state.endedAt === null, 'GAME_ENDED')
}

function requireNoPoll(state: RoomState) {
  requireRoom(!state.poll?.open, 'POLL_OPEN')
}

function openPoll(state: RoomState, id: string): Poll {
  const poll = state.poll
  requireRoom(poll && poll.open && poll.id === id, 'POLL_UNAVAILABLE')
  return poll
}

function requireHost(state: RoomState, actor: string) {
  requireRoom(actor === state.hostId, 'HOST_ONLY')
}

function change(state: RoomState, updates: Partial<RoomState>): RoomState {
  return { ...state, ...updates, updatedAt: Date.now(), version: state.version + 1 }
}

function event() {
  return { id: crypto.randomUUID(), at: Date.now() }
}

function clearGame(gameId: string = crypto.randomUUID()) {
  return {
    gameId,
    phase: '',
    endedAt: null,
    result: null,
    locked: false,
    closed: false,
    assignments: [],
    messages: [],
    cards: [],
    prompts: [],
    audit: [],
    poll: null,
  }
}

export function createRoom(code: string, hostId: string, name: string): RoomState {
  const now = Date.now()
  return {
    ...clearGame(),
    code: label(code, 40),
    version: 1,
    hostId: label(hostId, 128),
    hostName: label(name, 32),
    createdAt: now,
    updatedAt: now,
    players: [],
  }
}

export function joinRoom(state: RoomState, id: string, name: string): RoomState {
  requireRoom(!state.closed, 'ROOM_CLOSED')
  requireRoom(!state.locked && !state.assignments.length, 'ROOM_LOCKED')
  requireRoom(state.players.length < 15, 'ROOM_FULL')
  const seatId = label(id, 128)
  const displayName = label(name, 32)
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
  requireRoom(
    ![state.hostName, ...state.players.map(seat => seat.name)].some(
      existing => normalize(existing) === normalize(displayName),
    ),
    'NAME_TAKEN',
  )
  requireRoom(seatId !== state.hostId && !state.players.some(seat => seat.id === seatId), 'SEAT_TAKEN')
  return change(state, {
    players: [...state.players, { id: seatId, name: displayName, ready: false, status: '' }],
  })
}

// Rejection sampling avoids modulo bias and keeps random dealing server-authoritative.
function shuffled<T>(items: T[]): T[] {
  const result = items.slice()
  const random = new Uint32Array(1)
  for (let i = result.length - 1; i > 0; i--) {
    const size = i + 1
    const bound = 0x100000000 - (0x100000000 % size)
    do {
      crypto.getRandomValues(random)
    } while (random[0] >= bound)
    const j = random[0] % size
    const previous = result[i]
    result[i] = result[j]
    result[j] = previous
  }
  return result
}

function deal(state: RoomState, input: Array<RoleCard & { to?: string }>): RoomState {
  requireLobby(state)
  const count = state.players.length
  requireRoom(count >= 5 && count <= 15, 'PLAYER_COUNT')
  requireRoom(state.players.every(seat => seat.ready), 'NOT_ALL_READY')
  requireRoom(Array.isArray(input) && input.length === count, 'DECK_SIZE')
  const cards = input.map(card => {
    requireRoom(card && typeof card === 'object', 'INVALID_DECK')
    return { to: card.to, title: label(card.title, 80), text: field(card.text, 1600, true) }
  })
  const auto = cards.every(card => card.to === undefined)
  const seats = auto ? shuffled(state.players).map(seat => seat.id) : cards.map(card => {
    requireRoom(typeof card.to === 'string', 'INVALID_DECK')
    return seatById(state, card.to).id
  })
  requireRoom(new Set(seats).size === count, 'INVALID_DECK')
  const assignments = cards.map((card, index) => ({ to: seats[index], title: card.title, text: card.text }))
  return change(state, { locked: true, assignments })
}

function appendInfo(state: RoomState, to: string, role: RoleCard, actor: string): InformationCard[] {
  // Keep up to eight information cards per person; another player's traffic cannot evict them.
  const existing = state.cards.filter(card => card.to === to)
  const oldest = existing.length >= 8 ? existing[0].id : null
  return [...state.cards.filter(card => card.id !== oldest), { ...event(), ...role, to, from: actor }]
}

function appendAudit(state: RoomState, kind: AuditEntry['kind'], to: string, text: string, reason: string) {
  return [...state.audit.slice(-63), { ...event(), kind, to, text, reason }]
}

export function applyCommand(state: RoomState, actor: string, cmd: RoomCommand): RoomState {
  requireMember(state, actor)
  requireRoom(!state.closed, 'ROOM_CLOSED')
  requireRoom(cmd && typeof cmd === 'object', 'INVALID_COMMAND')
  switch (cmd.type) {
    case 'ready': {
      requireLobby(state)
      seatById(state, actor)
      requireRoom(typeof cmd.ready === 'boolean', 'INVALID_COMMAND')
      return change(state, { players: state.players.map(seat => seat.id === actor ? { ...seat, ready: cmd.ready } : seat) })
    }
    case 'seat': {
      requireHost(state, actor)
      requireLobby(state)
      requireRoom(Array.isArray(cmd.order) && cmd.order.length === state.players.length, 'INVALID_ORDER')
      requireRoom(new Set(cmd.order).size === state.players.length, 'INVALID_ORDER')
      return change(state, { players: cmd.order.map(id => seatById(state, id)) })
    }
    case 'lock': {
      requireHost(state, actor)
      requireLobby(state)
      requireRoom(typeof cmd.locked === 'boolean', 'INVALID_COMMAND')
      return change(state, { locked: cmd.locked })
    }
    case 'remove': {
      requireHost(state, actor)
      requireLobby(state)
      seatById(state, cmd.id)
      return change(state, { players: state.players.filter(seat => seat.id !== cmd.id) })
    }
    case 'chat': {
      if (cmd.to !== null) {
        requireMember(state, cmd.to)
        requireRoom(cmd.to !== actor, 'INVALID_RECIPIENT')
      }
      const message: Message = { ...event(), from: actor, to: cmd.to, text: field(cmd.text, 800) }
      return change(state, { messages: [...state.messages.slice(-95), message] })
    }
    case 'deal': {
      requireHost(state, actor)
      return deal(state, cmd.cards)
    }
    case 'phase': {
      requireHost(state, actor)
      requireGame(state)
      requireNoPoll(state)
      return change(state, { phase: label(cmd.name, 80) })
    }
    case 'card': {
      requireHost(state, actor)
      requireGame(state)
      seatById(state, cmd.to)
      const role = { title: label(cmd.title, 80), text: field(cmd.text, 1200) }
      return change(state, { cards: appendInfo(state, cmd.to, role, actor) })
    }
    case 'prompt': {
      requireHost(state, actor)
      requireGame(state)
      seatById(state, cmd.to)
      const prompt: Prompt = { ...event(), to: cmd.to, text: field(cmd.text, 800), answer: null }
      const prior = state.prompts.filter(item => item.to === cmd.to)
      const discard = prior.length >= 6 ? prior.find(item => item.answer !== null) : null
      requireRoom(prior.length < 6 || discard, 'PROMPT_LIMIT')
      return change(state, { prompts: [...state.prompts.filter(item => item.id !== discard?.id), prompt] })
    }
    case 'answer': {
      requireGame(state)
      const request = state.prompts.find(item => item.id === cmd.id && item.to === actor)
      requireRoom(request && request.answer === null, 'PROMPT_UNAVAILABLE')
      const answer = field(cmd.text, 800)
      return change(state, { prompts: state.prompts.map(item => item.id === request.id ? { ...item, answer } : item) })
    }
    case 'status': {
      requireHost(state, actor)
      requireGame(state)
      seatById(state, cmd.id)
      const status = label(cmd.status, 48, true)
      const reason = field(cmd.reason, 240)
      return change(state, {
        players: state.players.map(seat => seat.id === cmd.id ? { ...seat, status } : seat),
        audit: appendAudit(state, 'status', cmd.id, status, reason),
      })
    }
    case 'correctRole': {
      requireHost(state, actor)
      requireGame(state)
      const previous = state.assignments.find(card => card.to === cmd.to)
      requireRoom(previous, 'UNKNOWN_SEAT')
      const role = { title: label(cmd.title, 80), text: field(cmd.text, 1600, true) }
      const reason = field(cmd.reason, 240)
      return change(state, {
        assignments: state.assignments.map(card => card.to === cmd.to ? { to: cmd.to, ...role } : card),
        cards: appendInfo(state, cmd.to, { title: previous.title, text: previous.text }, actor),
        audit: appendAudit(state, 'role', cmd.to, role.title, reason),
      })
    }
    case 'poll': {
      requireHost(state, actor)
      requireGame(state)
      requireRoom(state.phase.length > 0, 'PHASE_REQUIRED')
      requireNoPoll(state)
      return change(state, { poll: { id: crypto.randomUUID(), question: field(cmd.question, 240), open: true, votes: [] } })
    }
    case 'vote': {
      requireGame(state)
      seatById(state, actor)
      const poll = openPoll(state, cmd.pollId)
      requireRoom(typeof cmd.yes === 'boolean', 'INVALID_COMMAND')
      return change(state, { poll: { ...poll, votes: [...poll.votes.filter(vote => vote.by !== actor), { by: actor, yes: cmd.yes }] } })
    }
    case 'closePoll': {
      requireHost(state, actor)
      requireGame(state)
      const poll = openPoll(state, cmd.pollId)
      return change(state, { poll: { ...poll, open: false } })
    }
    case 'end': {
      requireHost(state, actor)
      requireGame(state)
      requireRoom(state.phase.length > 0, 'PHASE_REQUIRED')
      requireNoPoll(state)
      return change(state, { result: field(cmd.result, 500), endedAt: Date.now() })
    }
    case 'reset': {
      requireHost(state, actor)
      return change(state, {
        ...clearGame(),
        players: state.players.map(seat => ({ ...seat, ready: false, status: '' })),
      })
    }
    case 'close': {
      requireHost(state, actor)
      return change(state, {
        ...clearGame(state.gameId),
        players: state.players.map(seat => ({ ...seat, ready: false, status: '' })),
        closed: true,
        locked: true,
      })
    }
    default:
      throw new RoomError('INVALID_COMMAND')
  }
}

export function projectRoom(state: RoomState, actor: string, onlineIds: string[]): RoomView {
  requireMember(state, actor)
  const own = state.assignments.find(card => card.to === actor)
  const host = actor === state.hostId
  const visible = (item: { to: string }) => host || item.to === actor
  const poll = state.poll
  const online = new Set(onlineIds)
  return {
    code: state.code,
    gameId: state.gameId,
    version: state.version,
    me: actor,
    hostId: state.hostId,
    hostName: state.hostName,
    hostOnline: online.has(state.hostId),
    players: state.players.map(seat => ({ ...seat, online: online.has(seat.id) })),
    locked: state.locked,
    closed: state.closed,
    dealt: state.assignments.length > 0,
    phase: state.phase,
    endedAt: state.endedAt,
    result: state.result,
    role: own ? { title: own.title, text: own.text } : null,
    assignments: host ? state.assignments : [],
    messages: state.messages.filter(message => message.from === actor || message.to === actor || message.to === null),
    cards: state.cards.filter(visible),
    prompts: state.prompts.filter(visible),
    audit: host ? state.audit : [],
    poll: poll ? {
      id: poll.id,
      question: poll.question,
      open: poll.open,
      yes: poll.open ? null : poll.votes.filter(vote => vote.yes).length,
      no: poll.open ? null : poll.votes.filter(vote => !vote.yes).length,
      myVote: poll.votes.find(vote => vote.by === actor)?.yes ?? null,
    } : null,
  }
}
