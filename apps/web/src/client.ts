import type { RoomCommand, RoomView } from "../../../packages/shared/room";

export type Language = "zh" | "en";
export type Session = { code: string; id: string; token: string };
type SignedIn = Session & { view: RoomView };
export type LinkState = "connecting" | "online" | "offline" | "ended";

const config = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, "");
const base = config || (import.meta.env.DEV ? "/room-api" : "");
export const serviceConfigured = Boolean(base);
const sessionKey = (code: string) => "roomkit.seat." + code.toUpperCase();

export function getSession(code: string): Session | null {
  try {
    const saved = JSON.parse(localStorage.getItem(sessionKey(code)) || "null");
    if (
      saved &&
      saved.code === code.toUpperCase() &&
      typeof saved.id === "string" &&
      typeof saved.token === "string"
    )
      return saved;
  } catch {
    /* A browser can decline site storage. */
  }
  return null;
}

export function clearSession(code: string, expectedToken?: string) {
  if (expectedToken && getSession(code)?.token !== expectedToken) return;
  try {
    localStorage.removeItem(sessionKey(code));
  } catch {
    /* Storage is optional when leaving. */
  }
}

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(code);
  }
}

async function request<T>(
  path: string,
  session?: Session,
  body?: unknown,
): Promise<T> {
  if (!base) throw new ApiError("backend_unconfigured", 0);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (session) headers.Authorization = "Bearer " + session.token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 12000);
  try {
    response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new ApiError("network", 0);
  } finally {
    clearTimeout(deadline);
  }
  const data = await response.json().catch(() => {
    throw new ApiError("server_error", response.status);
  });
  if (!response.ok)
    throw new ApiError(
      typeof data.error === "string" ? data.error : "server_error",
      response.status,
    );
  return data as T;
}

function saveSeat(data: SignedIn): Session {
  const seat = { code: data.code, token: data.token, id: data.id };
  try {
    localStorage.setItem(sessionKey(seat.code), JSON.stringify(seat));
  } catch {
    throw new ApiError("storage", 0);
  }
  return seat;
}

function checkStorage() {
  try {
    const key = "roomkit.storage-check";
    localStorage.setItem(key, "1");
    localStorage.removeItem(key);
  } catch {
    throw new ApiError("storage", 0);
  }
}

export async function createRoom(name: string) {
  checkStorage();
  return saveSeat(
    await request<SignedIn>("/rooms", undefined, { name: name.trim() }),
  );
}
export async function joinRoom(code: string, name: string) {
  checkStorage();
  return saveSeat(
    await request<SignedIn>(
      "/rooms/" + encodeURIComponent(code.trim().toUpperCase()) + "/join",
      undefined,
      { name: name.trim() },
    ),
  );
}
const path = (s: Session) => "/rooms/" + encodeURIComponent(s.code);
export async function snapshot(s: Session) {
  return (await request<{ view: RoomView }>(path(s), s)).view;
}
export async function command(
  s: Session,
  view: RoomView,
  command: RoomCommand,
  actionId = crypto.randomUUID(),
) {
  return (
    await request<{ view: RoomView }>(path(s) + "/commands", s, {
      gameId: view.gameId,
      version: view.version,
      actionId,
      command,
    })
  ).view;
}

export function subscribe(
  s: Session,
  receive: (view: RoomView) => void,
  link: (value: LinkState) => void,
  error: (e: ApiError) => void,
) {
  let done = false,
    retries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let socket: WebSocket | null = null;
  const requeue = () => {
    if (done) return;
    link("offline");
    timer = setTimeout(
      connect,
      Math.min(15000, 700 * 2 ** Math.min(retries++, 5)),
    );
  };
  async function connect() {
    if (done) return;
    link("connecting");
    try {
      const { ticket } = await request<{ ticket: string }>(
        path(s) + "/ticket",
        s,
        {},
      );
      if (done) return;
      const url = new URL(base + path(s) + "/ws", location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("ticket", ticket);
      const ws = new WebSocket(url);
      socket = ws;
      ws.onmessage = (event) => {
        if (done) return;
        try {
          const payload = JSON.parse(event.data);
          if (payload.view) {
            retries = 0;
            link("online");
            receive(payload.view);
          }
        } catch {
          ws.close();
        }
      };
      ws.onclose = requeue;
      ws.onerror = () => ws.close();
    } catch (e) {
      if (done) return;
      const failure = e instanceof ApiError ? e : new ApiError("network", 0);
      if (
        [401, 403, 404, 410].includes(failure.status) ||
        failure.code === "backend_unconfigured"
      ) {
        link("ended");
        error(failure);
        return;
      }
      requeue();
    }
  }
  void connect();
  return () => {
    done = true;
    if (timer) clearTimeout(timer);
    if (socket) {
      socket.onclose = null;
      socket.close(1000, "Leaving table");
    }
  };
}

const errors: Record<string, [string, string]> = {
  origin_denied: [
    "当前网址未获房间服务授权。",
    "The room service does not allow this site origin.",
  ],
  service_error: [
    "房间服务遇到问题，请稍后重试。",
    "The room service encountered an error. Please retry.",
  ],
  action_id_used: [
    "操作已更新，请核对后重试。",
    "Review the updated table and try again.",
  ],
  seat_replaced: [
    "本浏览器的席位已更新，请返回大厅。",
    "This browser’s seat changed. Return to the lobby.",
  ],
  try_again: [
    "暂时无法分配房间，请重试。",
    "A room could not be allocated. Please retry.",
  ],
  invalid_ticket: [
    "实时连接凭据已过期，请重新连接。",
    "This live connection ticket expired. Reconnect to the table.",
  ],
  payload_too_large: [
    "提交内容过长，请缩短后重试。",
    "This submission is too large. Shorten it and retry.",
  ],
  route_not_found: [
    "房间服务地址有误。",
    "The room service address is incorrect.",
  ],
  invalid_text: [
    "请检查输入长度并移除不支持的字符。",
    "Check the field lengths and remove unsupported characters.",
  ],
  unknown_seat: [
    "该席位已不在房间中。",
    "This seat is no longer at the table.",
  ],
  not_member: [
    "此凭据不属于该房间。",
    "This credential does not belong to this room.",
  ],
  lobby_only: [
    "此操作仅在发牌前可用。",
    "This action is available before dealing.",
  ],
  deal_required: ["请先为所有席位发牌。", "Deal cards to all seats first."],
  game_ended: ["本局已结束。", "This round has ended."],
  poll_open: ["请先结束当前投票。", "Close the current poll first."],
  poll_unavailable: [
    "该投票已结束或已更新。",
    "This poll has closed or changed.",
  ],
  host_only: [
    "此操作仅供主持人使用。",
    "Only the moderator can perform this action.",
  ],
  name_taken: ["此昵称已有人使用。", "This nickname is in use."],
  seat_taken: ["席位已有玩家。", "This seat is occupied."],
  player_count: ["发牌需要 5–15 名玩家。", "Dealing requires 5–15 players."],
  not_all_ready: [
    "等待所有玩家准备就绪。",
    "Wait for all players to be ready.",
  ],
  deck_size: ["每个席位都需要一张身份卡。", "Each seat needs one role card."],
  invalid_deck: [
    "请为每位玩家分配一张有效的身份卡。",
    "Assign one valid role card per player.",
  ],
  invalid_command: [
    "操作无效，请刷新后重试。",
    "Invalid action. Refresh and try again.",
  ],
  invalid_order: [
    "席位已变动，请重新选择顺序。",
    "The seats changed. Choose the order again.",
  ],
  invalid_recipient: ["请重新选择接收者。", "Select a valid recipient."],
  prompt_limit: [
    "该玩家待答问题已满。",
    "This player has reached the limit on pending prompts.",
  ],
  prompt_unavailable: [
    "该问题已答复或失效。",
    "This prompt was answered or has expired.",
  ],
  phase_required: [
    "主持人须先设置阶段。",
    "The moderator must set a phase first.",
  ],
  too_many_connections: [
    "该席位打开的页面过多，请关闭多余页面后重试。",
    "Too many open tabs for this seat. Close another tab and retry.",
  ],
  backend_unconfigured: [
    "尚未配置公开联机服务。",
    "The multiplayer service has not been configured.",
  ],
  network: [
    "连接未完成，请检查网络后重试。",
    "Could not reach the room service. Check your connection and retry.",
  ],
  server_error: [
    "房间服务暂时无法处理此请求。",
    "The room service could not process this request.",
  ],
  unauthorized: [
    "席位凭据已失效。请返回大厅，联系主持人重新加入。",
    "This seat is no longer available. Return to the lobby and contact the host to rejoin.",
  ],
  room_not_found: [
    "找不到这个房间，请核对邀请码。",
    "No room found. Check the invitation code.",
  ],
  room_closed: ["房间已关闭。", "This room has closed."],
  closed: ["房间已关闭。", "This room has closed."],
  room_full: ["房间满员。", "The room is full."],
  room_locked: ["主持人已锁定入座。", "The host has locked the room."],
  stale_game: [
    "本房间已开新局。已刷新桌面，请重新选择。",
    "A new round has started. The table has refreshed. Choose again.",
  ],
  stale_version: [
    "桌面已有更新。已刷新，请核对后再提交。",
    "The table changed. Review the refreshed table and submit again.",
  ],
  storage: [
    "请允许此网站保存席位，以便刷新后返回房间。",
    "Allow this site to store your seat so you can return after refreshing.",
  ],
  rate_limited: [
    "操作过于频繁，稍后再试。",
    "Too many requests. Please try again shortly.",
  ],
  forbidden: [
    "当前席位没有这项权限。",
    "Your seat does not have permission for this action.",
  ],
  invalid_name: ["请输入有效昵称。", "Enter a valid nickname."],
  duplicate_name: [
    "该昵称已被使用，请更换昵称。",
    "That nickname is in use. Choose another.",
  ],
  not_ready: ["需要所有玩家准备就绪。", "All players must be ready."],
  invalid_phase: [
    "当前阶段无法执行此操作。",
    "This action is unavailable in the current phase.",
  ],
};
export function formatError(e: unknown, lang: Language): string {
  const code =
    typeof e === "string" ? e : e instanceof Error ? e.message : "server_error";
  const message =
    errors[code.toLowerCase()] ||
    errors[code.toLowerCase().replace(/^err_/, "")];
  if (message) return message[lang === "zh" ? 0 : 1];
  return (
    (lang === "zh"
      ? "当前无法完成操作，原因代码 "
      : "Action unavailable. Reason code ") + code.slice(0, 75)
  );
}

export async function recoverRoom(
  code: string,
  token: string,
): Promise<Session> {
  checkStorage();
  const normalized = code.trim().toUpperCase();
  const data = await request<SignedIn>(
    "/rooms/" + encodeURIComponent(normalized) + "/recover",
    { code: normalized, id: "", token: token.trim() },
    {},
  );
  return saveSeat(data);
}
