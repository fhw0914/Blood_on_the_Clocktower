// The small Workers API surface this service uses also defines the local test adapter.
export interface Sql {
  exec<T extends object = Record<string, unknown>>(query: string, ...bindings: Array<string | number | null>): {
    toArray(): T[]
  }
}

export interface RoomSocket extends WebSocket {
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
}

export interface RoomContext {
  storage: {
    sql: Sql
    transactionSync<T>(callback: () => T): T
    setAlarm(at: number): Promise<void>
    deleteAll(): Promise<void>
  }
  acceptWebSocket(ws: RoomSocket, tags?: string[]): void
  getWebSockets(tag?: string): RoomSocket[]
}

export interface Env {
  ROOMS: {
    idFromName(name: string): unknown
    get(id: unknown): { fetch(request: Request): Promise<Response> }
  }
  ADMISSIONS: { limit(options: {key: string}): Promise<{success: boolean}> }
  ALLOWED_ORIGINS: string
  IDLE_HOURS?: string
  FINISHED_HOURS?: string
}

declare global {
  var WebSocketPair: new () => {0: RoomSocket; 1: RoomSocket}
}
