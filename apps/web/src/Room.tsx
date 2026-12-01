import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { RoomCommand, RoomView } from "../../../packages/shared/room";
import {
  ApiError,
  clearSession,
  command,
  formatError,
  getSession,
  snapshot,
  subscribe,
} from "./client";
import type { Language, LinkState } from "./client";
import "./panel.css";

type Txt = (zh: string, en: string) => string;
type Run = (c: RoomCommand) => Promise<boolean>;
type Tab = "table" | "cards" | "chat" | "host";
type RoomProps = {
  code: string;
  lang: Language;
  onLeave: () => void;
  onLanguageChange?: () => void;
};
type Ui = { v: RoomView; t: Txt; run: Run; busy: boolean };
type Player = RoomView["players"][number];
const avatar = (name: string) => Array.from(name.trim())[0] || "·";
const author = (v: RoomView, id: string) =>
  id === v.hostId
    ? v.hostName
    : v.players.find((p) => p.id === id)?.name || "—";
function stamp(at: number, en: boolean) {
  return new Date(at).toLocaleTimeString(en ? "en-AU" : "zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}
function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const strokes: Record<string, ReactNode> = {
    tower: (
      <>
        <path d="M5 21h14M7 21V9l5-6 5 6v12M9 9h6M10 21v-5h4v5" />
        <circle cx="12" cy="12" r="1" />
      </>
    ),
    table: (
      <>
        <ellipse cx="12" cy="12" rx="8" ry="5" />
        <path d="M7 5h2m6 0h2M7 19h2m6 0h2" />
      </>
    ),
    cards: (
      <>
        <rect x="7" y="5" width="13" height="16" rx="2" />
        <path d="m7 17-3-1 1-13 12 1M11 10h5m-5 4h3" />
      </>
    ),
    chat: (
      <>
        <path d="M20 14a2 2 0 0 1-2 2H9l-5 4v-4H3V5h17z" />
        <path d="M7 9h9m-9 3h5" />
      </>
    ),
    host: (
      <>
        <path d="M4 7h16M4 12h16M4 17h16" />
        <circle cx="9" cy="7" r="2" />
        <circle cx="15" cy="12" r="2" />
        <circle cx="8" cy="17" r="2" />
      </>
    ),
    link: (
      <>
        <path d="m10 14 4-4m-5 1-2 2a3 3 0 0 0 4 4l3-3m1-1 2-2a3 3 0 0 0-4-4l-3 3" />
      </>
    ),
    lock: (
      <>
        <rect x="5" y="10" width="14" height="11" rx="2" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />
      </>
    ),
    ballot: (
      <>
        <path d="m6 10-3 4v6h18v-6l-3-4M3 14h18m-10-4-3-3 6-5 3 3z" />
      </>
    ),
    pen: (
      <>
        <path d="m4 16-1 5 5-1L20 8l-4-4zM13 7l4 4" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {strokes[name]}
    </svg>
  );
}
function Tag({ children, tone = "" }: { children: ReactNode; tone?: string }) {
  return <span className={"rt-tag " + tone}>{children}</span>;
}
function Block({
  title,
  icon,
  children,
  aside,
}: {
  title: string;
  icon?: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="rt-block">
      <header>
        <h2>
          {icon && <Icon name={icon} />} {title}
        </h2>
        {aside}
      </header>
      {children}
    </section>
  );
}
function Guard({
  label,
  detail,
  t,
  busy,
  act,
}: {
  label: string;
  detail: string;
  t: Txt;
  busy: boolean;
  act: () => Promise<boolean>;
}) {
  const [ask, setAsk] = useState(false);
  return ask ? (
    <div className="rt-confirm">
      <span>{detail}</span>
      <div className="rt-actions">
        <button
          type="button"
          className="rt-danger"
          disabled={busy}
          onClick={async () => {
            if (await act()) setAsk(false);
          }}
        >
          {t("确认", "Confirm")}
        </button>
        <button type="button" onClick={() => setAsk(false)}>
          {t("取消", "Cancel")}
        </button>
      </div>
    </div>
  ) : (
    <button
      type="button"
      className="rt-quiet"
      disabled={busy}
      onClick={() => setAsk(true)}
    >
      {label}
    </button>
  );
}
function useScreenCover(hide: () => void) {
  useEffect(() => {
    const cover = () => {
      if (document.hidden) hide();
    };
    document.addEventListener("visibilitychange", cover);
    return () => document.removeEventListener("visibilitychange", cover);
  }, [hide]);
}

export default function Room({
  code,
  lang,
  onLeave,
  onLanguageChange,
}: RoomProps) {
  const [v, setView] = useState<RoomView | null>(null),
    [link, setLink] = useState<LinkState>("connecting"),
    [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false),
    [retry, setRetry] = useState(0);
  const session = useRef<ReturnType<typeof getSession>>(null);
  const latest = useRef<RoomView | null>(null),
    executing = useRef(false),
    [backAllowed, setBackAllowed] = useState(false);
  const t: Txt = (zh, en) => (lang === "zh" ? zh : en);
  const accept = useCallback((next: RoomView, presenceChange = false) => {
    if (
      !latest.current ||
      next.version > latest.current.version ||
      (presenceChange && next.version === latest.current.version)
    ) {
      latest.current = next;
      setView(next);
    }
  }, []);
  useEffect(() => {
    const s = getSession(code);
    session.current = s;
    let active = true;
    latest.current = null;
    setView(null);
    setLink("connecting");
    setError(null);
    setBackAllowed(false);
    if (!s) {
      setBackAllowed(true);
      setError(new ApiError("unauthorized", 401));
      setLink("ended");
      return;
    }
    const terminal = (e: ApiError) => {
      if (!active) return;
      setError(e);
      if ([401, 404, 410].includes(e.status)) {
        clearSession(code, s.token);
        setBackAllowed(true);
      }
    };
    void snapshot(s)
      .then((view) => {
        if (active) accept(view);
      })
      .catch((e) => {
        if (active) terminal(e);
      });
    const stop = subscribe(
      s,
      (view) => {
        if (active) {
          accept(view, true);
          setError((previous: unknown) =>
            previous instanceof ApiError && !previous.status ? null : previous,
          );
        }
      },
      (state) => {
        if (active) setLink(state);
      },
      terminal,
    );
    function checkLocalSeat(event: StorageEvent) {
      if (
        event.storageArea !== localStorage ||
        getSession(code)?.token === s?.token
      )
        return;
      active = false;
      stop();
      session.current = null;
      latest.current = null;
      setView(null);
      setBackAllowed(true);
      setLink("ended");
      setError(new ApiError("seat_replaced", 401));
    }
    window.addEventListener("storage", checkLocalSeat);
    return () => {
      active = false;
      stop();
      session.current = null;
      window.removeEventListener("storage", checkLocalSeat);
    };
  }, [accept, code, retry]);

  const pending = useRef<{
    key: string;
    id: ReturnType<typeof crypto.randomUUID>;
    v: RoomView;
  } | null>(null);
  const run: Run = async (c) => {
    if (executing.current) return false;
    const s = session.current,
      now = latest.current;
    if (!s || !now) return false;
    const key = now.gameId + JSON.stringify(c),
      attempt =
        pending.current?.key === key
          ? pending.current
          : { key, id: crypto.randomUUID(), v: now };
    executing.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await command(s, attempt.v, c, attempt.id);
      if (s !== session.current) return false;
      accept(next);
      pending.current = null;
      return true;
    } catch (e) {
      if (s !== session.current) return false;
      setError(e);
      pending.current =
        e instanceof ApiError && e.status === 0 ? attempt : null;
      if (e instanceof ApiError && e.status === 409) {
        try {
          accept(await snapshot(s));
        } catch {
          /* Reconnection also fetches the latest projection. */
        }
      }
      if (e instanceof ApiError && [401, 404, 410].includes(e.status)) {
        clearSession(code, s.token);
        setBackAllowed(true);
      }
      return false;
    } finally {
      executing.current = false;
      setBusy(false);
    }
  };
  const closed =
    !!v?.closed ||
    (error instanceof ApiError && error.code.toLowerCase() === "room_closed");
  const linkText = {
    online: t("实时连接", "Live"),
    connecting: t("正在连接", "Connecting"),
    offline: t("正在重连", "Reconnecting"),
    ended: t("连接已结束", "Disconnected"),
  }[link];
  return (
    <div className="rt-page" lang={lang === "zh" ? "zh-CN" : "en"}>
      <header className="rt-top">
        <div className="rt-shell">
          <button type="button" className="rt-brand" onClick={onLeave}>
            <span className="rt-mark">
              <Icon name="tower" size={25} />
            </span>
            <strong>{t("暮港议事厅", "Dusk Harbor")}</strong>
          </button>
          <div className="rt-top-actions">
            <span className={"rt-linkstate " + link}>
              <i />
              {linkText}
            </span>
            {onLanguageChange && (
              <button type="button" onClick={onLanguageChange}>
                {t("EN", "中文")}
              </button>
            )}
            <button type="button" onClick={onLeave}>
              {t("大厅", "Lobby")}
            </button>
          </div>
        </div>
      </header>
      <main className="rt-shell rt-main">
        {error != null && (
          <div role="alert" className="rt-error">
            {formatError(error, lang)}{" "}
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label={t("关闭提示", "Dismiss")}
            >
              ×
            </button>
          </div>
        )}
        {!v || backAllowed || closed ? (
          <section className="rt-block rt-wait">
            <Icon name="table" size={36} />
            <h1>
              {closed
                ? t("房间已关闭", "Room closed")
                : backAllowed
                  ? t("席位不可用", "Seat unavailable")
                  : t("正在打开主持桌", "Opening your table")}
            </h1>
            <p>
              {t("房间代码", "Room code")} <b>{code}</b>
            </p>
            <div className="rt-actions">
              <button onClick={onLeave}>
                {t("返回大厅", "Return to lobby")}
              </button>
              {!backAllowed && !closed && (
                <button onClick={() => setRetry((i) => i + 1)}>
                  {t("重新连接", "Reconnect")}
                </button>
              )}
            </div>
          </section>
        ) : (
          <RoomBody
            key={v.gameId}
            v={v}
            run={run}
            busy={busy || link !== "online"}
            t={t}
            lang={lang}
          />
        )}
      </main>
    </div>
  );
}

function RoomBody({ v, run, busy, t, lang }: Ui & { lang: Language }) {
  const host = v.hostId === v.me,
    [tab, setTab] = useState<Tab>("table"),
    [invite, setInvite] = useState(""),
    [copied, setCopied] = useState(false);
  const [read, setRead] = useState<Record<string, number>>({}),
    [channel, setChannel] = useState("public");
  const roomUrl = new URL(location.href);
  roomUrl.hash = "/room/" + v.code;
  const inviteFriends = async () => {
    setInvite(roomUrl.href);
    try {
      await navigator.clipboard.writeText(roomUrl.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const group = (m: RoomView["messages"][number]) =>
    m.to === null ? "public" : m.from === v.me ? m.to : m.from;
  const unread = (id: string) =>
    v.messages.filter(
      (m) => m.from !== v.me && group(m) === id && m.at > (read[id] || 0),
    ).length;
  const total = v.messages.filter(
    (m) => m.from !== v.me && m.at > (read[group(m)] || 0),
  ).length;
  const upto = v.messages.reduce(
    (a, m) => (group(m) === channel ? Math.max(a, m.at) : a),
    0,
  );
  useEffect(() => {
    if (tab === "chat" && upto)
      setRead((prev) =>
        (prev[channel] || 0) >= upto ? prev : { ...prev, [channel]: upto },
      );
  }, [tab, channel, upto]);
  const phase = v.result
    ? t("本局结束", "Round ended")
    : v.phase ||
      (v.dealt ? t("身份已发放", "Cards dealt") : t("等待入座", "Seating"));
  const tabs: { id: Tab; label: string; icon: string }[] = [
    { id: "table", label: t("桌面", "Table"), icon: "table" },
    {
      id: "cards",
      label: host
        ? t("剧本与私信", "Script & prompts")
        : t("我的手牌", "My cards"),
      icon: "cards",
    },
    { id: "chat", label: t("聊天", "Chat"), icon: "chat" },
  ];
  if (host)
    tabs.push({
      id: "host",
      label: t("主持管理", "Host controls"),
      icon: "host",
    });
  const props = { v, run, t, busy };
  return (
    <>
      <div className="rt-heading">
        <div>
          <div className="rt-eyeline">
            <span>
              {t("房间", "Room")} <b>{v.code}</b>
            </span>
            <i />
            {host ? t("主持人", "Moderator") : t("玩家席", "Player seat")}
          </div>
          <h1>{phase}</h1>
          <p>
            {t("主持人", "Moderator")} <strong>{v.hostName}</strong>
            <span className="rt-slash">/</span>
            {v.players.length} / 15 {t("席", "seats")}
          </p>
        </div>
        <div className="rt-invite">
          <button className="rt-outline" type="button" onClick={inviteFriends}>
            <Icon name="link" />
            {t("邀请朋友", "Invite friends")}
          </button>
          {invite && (
            <div>
              <label>
                {copied
                  ? t("邀请链接已复制", "Invitation copied")
                  : t("复制邀请链接", "Copy this invitation")}
                <input
                  aria-label={t("邀请链接", "Invitation link")}
                  readOnly
                  value={invite}
                  onFocus={(e) => e.target.select()}
                />
              </label>
              <button
                onClick={() => setInvite("")}
                aria-label={t("收起邀请", "Hide invitation")}
              >
                ×
              </button>
            </div>
          )}
        </div>
      </div>
      {!v.hostOnline && !host && (
        <p role="status" className="rt-notice">
          {t(
            "主持人暂离。房间已保留，等待主持人返回。",
            "The moderator is offline. The table is saved while you wait.",
          )}
        </p>
      )}
      <nav className="rt-tabs" aria-label={t("房间区域", "Room navigation")}>
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-current={tab === item.id ? "page" : undefined}
            onClick={() => setTab(item.id)}
          >
            <Icon name={item.icon} />
            {item.label}
            {item.id === "chat" && total > 0 && (
              <b>{total > 99 ? "99+" : total}</b>
            )}
            {item.id === "cards" &&
              v.prompts.some((p) => p.answer === null) && (
                <span
                  className="rt-pin"
                  aria-label={t("有待答问题", "Pending question")}
                >
                  •
                </span>
              )}
          </button>
        ))}
      </nav>
      {tab === "table" && (
        <div className="rt-columns">
          <section className="rt-block">
            <header>
              <h2>
                <Icon name="table" />
                {t("席位图", "Seating plan")}
              </h2>
              <Tag tone={v.locked ? "" : "good"}>
                {v.locked
                  ? t("已锁座", "Seats locked")
                  : t("开放入座", "Open seats")}
              </Tag>
            </header>
            <Seats v={v} t={t} />
          </section>
          <div className="rt-stack">
            <Block title={t("当前事项", "At the table")} icon="pen">
              <div className="rt-pad">
                {v.result ? (
                  <>
                    <p className="rt-kicker">
                      {t("主持人公布的结果", "Moderator’s result")}
                    </p>
                    <p className="rt-outcome">{v.result}</p>
                  </>
                ) : !v.dealt ? (
                  <>
                    <strong>
                      {v.players.filter((p) => p.ready).length} /{" "}
                      {v.players.length} {t("已准备", "ready")}
                    </strong>
                    <p>
                      {host
                        ? t(
                            "5–15 名玩家全部准备后，可到「剧本与私信」发放自定义身份卡。",
                            "Once 5–15 players are ready, open Script & prompts to deal your custom cards.",
                          )
                        : t(
                            "确认入座后准备，主持人将发放本局的身份卡。",
                            "Mark your seat ready. Your moderator will deal the private cards.",
                          )}
                    </p>
                    {!host && (
                      <button
                        className="rt-primary"
                        disabled={busy}
                        onClick={() =>
                          run({
                            type: "ready",
                            ready: !v.players.find((p) => p.id === v.me)?.ready,
                          })
                        }
                      >
                        {v.players.find((p) => p.id === v.me)?.ready
                          ? t("取消准备", "Unready")
                          : t("准备就绪", "Ready up")}
                      </button>
                    )}
                    {host && (
                      <button onClick={() => setTab("cards")}>
                        {t("编写身份卡", "Write role cards")}
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <p>
                      {host
                        ? t(
                            "由你推进阶段、发起投票并记录裁定。",
                            "Advance phases, open polls and record your rulings.",
                          )
                        : t(
                            "身份、主持人信息和待答问题都在「我的手牌」。",
                            "Your role, private messages and prompts are in My cards.",
                          )}
                    </p>
                    <button onClick={() => setTab(host ? "host" : "cards")}>
                      {host
                        ? t("打开主持管理", "Open host controls")
                        : t("查看我的手牌", "Open my cards")}
                    </button>
                  </>
                )}
              </div>
            </Block>
            <Poll {...props} />
            <Recovery code={v.code} t={t} />
          </div>
        </div>
      )}
      {host && (
        <div hidden={tab !== "cards"}>
          <Script {...props} visible={tab === "cards"} />
        </div>
      )}
      {tab === "cards" && !host && <Hand {...props} />}
      {tab === "host" && host && <Controls {...props} />}
      {tab === "chat" && (
        <Chat
          {...props}
          lang={lang}
          channel={channel}
          setChannel={setChannel}
          unread={unread}
        />
      )}
    </>
  );
}

function Seats({ v, t }: { v: RoomView; t: Txt }) {
  const size = v.players.length;
  const status = (p: Player) =>
    p.status ||
    (!v.dealt
      ? p.ready
        ? t("已准备", "Ready")
        : t("未准备", "Not ready")
      : "");
  return (
    <>
      <div className="rt-seatmap" aria-hidden="true">
        <div className="rt-ring">
          <span className="rt-compass">
            <Icon name="tower" size={34} />
          </span>
          <strong>{v.code}</strong>
        </div>
        {v.players.map((p, i) => {
          const theta = (Math.PI * 2 * i) / size - Math.PI / 2;
          return (
            <div
              key={p.id}
              className={"rt-seat-token " + (p.id === v.me ? "chosen" : "")}
              style={{
                left: 50 + 39 * Math.cos(theta) + "%",
                top: 50 + 39 * Math.sin(theta) + "%",
              }}
            >
              <b>{i + 1}</b>
              <span title={p.name}>{p.name}</span>
            </div>
          );
        })}
      </div>
      {!size && (
        <p className="rt-pad rt-muted">
          {t(
            "空席已就绪。将邀请链接发送给第一位玩家。",
            "Your seats are open. Share the invitation with your first player.",
          )}
        </p>
      )}
      <ol className="rt-roster">
        {v.players.map((p, i) => (
          <li key={p.id}>
            <span className="rt-num">{String(i + 1).padStart(2, "0")}</span>
            <span className="rt-name">
              {p.name}
              {p.id === v.me && <small>{t("你", "You")}</small>}
            </span>
            <span className="rt-roster-info">
              {status(p) && <span>{status(p)}</span>}
              <span className={p.online ? "rt-ison" : "rt-muted"}>
                {p.online ? t("在线", "Online") : t("离线", "Offline")}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Poll({ v, run, busy, t }: Ui) {
  const p = v.poll;
  return (
    <Block
      title={t("投票箱", "Ballot box")}
      icon="ballot"
      aside={
        p && (
          <Tag tone={p.open ? "good" : ""}>
            {p.open ? t("进行中", "Open") : t("已结票", "Closed")}
          </Tag>
        )
      }
    >
      <div className="rt-pad">
        {!p ? (
          <p className="rt-empty">
            {t(
              "暂无投票。主持人可在阶段开始后发起议题。",
              "No poll yet. The moderator can open one during play.",
            )}
          </p>
        ) : (
          <>
            <strong className="rt-question">{p.question}</strong>
            {p.open ? (
              v.me === v.hostId ? (
                <>
                  <p>
                    {t(
                      "投票结束后公布票数。",
                      "Totals will be shown after voting closes.",
                    )}
                  </p>
                  <Guard
                    t={t}
                    busy={busy}
                    label={t("结束计票", "Close voting")}
                    detail={t(
                      "锁定当前选择并公布票数？",
                      "Lock the current ballots and show the totals?",
                    )}
                    act={() => run({ type: "closePoll", pollId: p.id })}
                  />
                </>
              ) : (
                <>
                  <div className="rt-actions rt-votes">
                    {[true, false].map((yes) => (
                      <button
                        key={String(yes)}
                        aria-pressed={p.myVote === yes}
                        disabled={busy}
                        onClick={() => run({ type: "vote", pollId: p.id, yes })}
                      >
                        {yes ? t("赞成", "Yes") : t("反对", "No")}
                      </button>
                    ))}
                  </div>
                  <p className="rt-muted">
                    {p.myVote === null
                      ? t("尚未投票", "No vote submitted")
                      : t(
                          "投票已记录，结票前可修改。",
                          "Vote recorded. You may change it before closing.",
                        )}
                  </p>
                </>
              )
            ) : (
              <div className="rt-totals">
                <span>
                  {t("赞成", "Yes")} <b>{p.yes}</b>
                </span>
                <span>
                  {t("反对", "No")} <b>{p.no}</b>
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </Block>
  );
}

function Hand({ v, t, run, busy }: Ui) {
  const [shown, setShown] = useState(false);
  useScreenCover(useCallback(() => setShown(false), []));
  return (
    <div className="rt-columns">
      <Block title={t("私有身份卡", "Private role card")} icon="lock">
        <div className={"rt-role " + (shown && v.role ? "revealed" : "")}>
          <Icon name={shown ? "cards" : "lock"} size={34} />
          <h3>
            {!v.role
              ? t("等待发牌", "Awaiting your role")
              : shown
                ? v.role.title
                : t("身份已遮挡", "Card concealed")}
          </h3>
          <p>
            {!v.role
              ? t(
                  "主持人发牌后，在此查看你的身份。",
                  "Your private role will appear here once dealt.",
                )
              : shown
                ? v.role.text
                : t(
                    "确认旁人无法看到屏幕后翻开。",
                    "Reveal when only you can see your screen.",
                  )}
          </p>
          {v.role && (
            <button type="button" onClick={() => setShown((s) => !s)}>
              {shown
                ? t("遮挡手牌", "Conceal cards")
                : t("查看私有手牌", "Reveal private cards")}
            </button>
          )}
        </div>
      </Block>
      <div className="rt-stack">
        <Block title={t("主持人问询", "Moderator prompts")} icon="pen">
          <div className="rt-pad">
            {!v.prompts.length ? (
              <p className="rt-empty">
                {t("暂无待答问题。", "No private prompts yet.")}
              </p>
            ) : !shown ? (
              <p>
                {t(
                  "翻开手牌后查看。",
                  "Reveal your cards to read the prompts.",
                )}
              </p>
            ) : (
              v.prompts
                .slice()
                .reverse()
                .map((p) => (
                  <PromptAnswer key={p.id} p={p} t={t} run={run} busy={busy} />
                ))
            )}
          </div>
        </Block>
        <Block title={t("我的信息卡", "My information")} icon="cards">
          <div className="rt-pad">
            {!v.cards.length ? (
              <p className="rt-empty">
                {t("暂无私有信息卡。", "No information cards yet.")}
              </p>
            ) : !shown ? (
              <p>
                {t(
                  "翻开手牌后查看。",
                  "Reveal your cards to read the messages.",
                )}
              </p>
            ) : (
              v.cards
                .slice()
                .reverse()
                .map((c) => (
                  <article className="rt-messagecard" key={c.id}>
                    <strong>{c.title}</strong>
                    <p>{c.text}</p>
                  </article>
                ))
            )}
          </div>
        </Block>
      </div>
    </div>
  );
}

function PromptAnswer({
  p,
  t,
  run,
  busy,
}: {
  p: RoomView["prompts"][number];
  t: Txt;
  run: Run;
  busy: boolean;
}) {
  const [answer, setAnswer] = useState("");
  return (
    <article className="rt-messagecard">
      <strong>{p.text}</strong>
      {p.answer !== null ? (
        <p>
          {t("你的答复", "Your response")} · {p.answer}
        </p>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (await run({ type: "answer", id: p.id, text: answer.trim() }))
              setAnswer("");
          }}
        >
          <label>
            {t("仅主持人可见", "Only the moderator can read this")}
            <input
              value={answer}
              maxLength={800}
              required
              onChange={(e) => setAnswer(e.target.value)}
            />
          </label>
          <button disabled={busy || !answer.trim()}>
            {t("提交答复", "Submit response")}
          </button>
        </form>
      )}
    </article>
  );
}

type Draft = { title: string; text: string };
function Script({ v, t, run, busy, visible }: Ui & { visible: boolean }) {
  const [dealMode, setDealMode] = useState<"direct" | "random">("direct"),
    [drafts, setDrafts] = useState<Record<string, Draft>>({}),
    [confirm, setConfirm] = useState(false),
    [showScript, setShowScript] = useState(false);
  useEffect(() => {
    if (!visible) setShowScript(false);
  }, [visible]);
  useScreenCover(useCallback(() => setShowScript(false), []));
  const targets = v.players.map((p) => p.id);
  const update = (id: string, field: keyof Draft, val: string) => {
    setConfirm(false);
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        title: prev[id]?.title || "",
        text: prev[id]?.text || "",
        [field]: val,
      },
    }));
  };
  const complete =
    targets.length >= 5 &&
    targets.every((id) => drafts[id]?.title.trim()) &&
    v.players.every((p) => p.ready);
  const doDeal = async (e: FormEvent) => {
    e.preventDefault();
    if (!complete || busy) return;
    if (!confirm) {
      setConfirm(true);
      return;
    }
    const cards = targets.map((id) => ({
      ...(dealMode === "direct" ? { to: id } : {}),
      title: drafts[id].title.trim(),
      text: (drafts[id].text || "").trim(),
    }));
    if (await run({ type: "deal", cards })) {
      setDrafts({});
      setConfirm(false);
    }
  };
  return (
    <div className="rt-columns">
      <Block
        title={t("自定义剧本", "Custom script")}
        icon="cards"
        aside={<Tag>{t("主持人私有", "Moderator only")}</Tag>}
      >
        <div className="rt-pad">
          {!v.dealt ? (
            <form onSubmit={doDeal}>
              <p>
                {t(
                  "为每个席位编写一张身份卡。只有获发者和主持人能查看内容。",
                  "Write one role card per seat. Each card is visible to its recipient and the moderator.",
                )}
              </p>
              <div className="rt-segment">
                {(["direct", "random"] as const).map((k) => (
                  <button
                    type="button"
                    key={k}
                    aria-pressed={dealMode === k}
                    onClick={() => {
                      setDealMode(k);
                      setConfirm(false);
                    }}
                  >
                    {k === "direct"
                      ? t("按席位发放", "Assign to seats")
                      : t("随机发放", "Shuffle & deal")}
                  </button>
                ))}
              </div>
              {!targets.length && (
                <p>
                  {t(
                    "请先邀请玩家入座。",
                    "Invite players to take seats first.",
                  )}
                </p>
              )}
              {targets.map((id, i) => (
                <fieldset className="rt-draft" key={id}>
                  <legend>
                    {dealMode === "direct"
                      ? i + 1 + " · " + author(v, id)
                      : t("身份卡", "Card") + " " + (i + 1)}
                  </legend>
                  <label>
                    {t("角色名称", "Role name")}
                    <input
                      value={drafts[id]?.title || ""}
                      maxLength={80}
                      required
                      onChange={(e) => update(id, "title", e.target.value)}
                    />
                  </label>
                  <label>
                    {t(
                      "能力与提示（可选）",
                      "Ability and instructions (optional)",
                    )}
                    <textarea
                      value={drafts[id]?.text || ""}
                      maxLength={1600}
                      rows={2}
                      onChange={(e) => update(id, "text", e.target.value)}
                    />
                  </label>
                </fieldset>
              ))}
              {confirm && (
                <p className="rt-notice" role="status">
                  {t(
                    "确认后锁定入座，所有玩家可立即查看分配给自己的身份。",
                    "Confirming locks seating and reveals each private role to its recipient.",
                  )}
                </p>
              )}
              <div className="rt-actions">
                <button className="rt-primary" disabled={busy || !complete}>
                  {confirm
                    ? t("确认秘密发放", "Confirm private deal")
                    : t("发放身份卡", "Deal role cards")}
                </button>
                {confirm && (
                  <button type="button" onClick={() => setConfirm(false)}>
                    {t("取消", "Cancel")}
                  </button>
                )}
              </div>
              {!complete && (
                <p className="rt-muted">
                  {t(
                    "需要 5–15 名已准备玩家，每人一张完整身份卡。",
                    "Requires 5–15 ready players and one complete role card per seat.",
                  )}
                </p>
              )}
            </form>
          ) : (
            <>
              <p>
                {t(
                  "玩家各自收到了私有身份卡。",
                  "All players received their private roles.",
                )}
              </p>
              <button type="button" onClick={() => setShowScript((s) => !s)}>
                {showScript
                  ? t("遮挡分配表", "Conceal assignments")
                  : t("查看身份分配", "Reveal assignments")}
              </button>
              {showScript &&
                v.assignments.map((c) => (
                  <article key={c.to} className="rt-messagecard">
                    <span className="rt-kicker">{author(v, c.to)}</span>
                    <strong>{c.title}</strong>
                    <p>{c.text}</p>
                  </article>
                ))}
            </>
          )}
        </div>
      </Block>
      <div className="rt-stack">
        <PrivateDesk v={v} t={t} busy={busy} run={run} />
        {v.cards.length > 0 && (
          <Block title={t("已发信息卡", "Sent information cards")} icon="cards">
            <div className="rt-pad">
              <details>
                <summary>
                  {t("查看记录", "View history")} ({v.cards.length})
                </summary>
                {v.cards
                  .slice()
                  .reverse()
                  .map((card) => (
                    <article className="rt-messagecard" key={card.id}>
                      <span className="rt-kicker">{author(v, card.to)}</span>
                      <strong>{card.title}</strong>
                      <p>{card.text}</p>
                    </article>
                  ))}
              </details>
            </div>
          </Block>
        )}
        <Block title={t("问询记录", "Prompt history")}>
          <div className="rt-pad">
            {!v.prompts.length ? (
              <p className="rt-empty">
                {t(
                  "玩家的私密答复将在这里显示。",
                  "Private responses will appear here.",
                )}
              </p>
            ) : (
              v.prompts
                .slice()
                .reverse()
                .map((p) => (
                  <article key={p.id} className="rt-messagecard">
                    <span className="rt-kicker">{author(v, p.to)}</span>
                    <strong>{p.text}</strong>
                    <p>{p.answer || t("等待答复", "Awaiting response")}</p>
                  </article>
                ))
            )}
          </div>
        </Block>
      </div>
    </div>
  );
}

function PrivateDesk({ v, t, run, busy }: Ui) {
  const [kind, setKind] = useState("card"),
    [toId, setTo] = useState(""),
    [title, setTitle] = useState(""),
    [text, setText] = useState(""),
    [reason, setReason] = useState(""),
    [sent, setSent] = useState(false);
  const to = v.players.some((p) => p.id === toId)
    ? toId
    : v.players[0]?.id || "";
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const cmd: RoomCommand =
      kind === "card"
        ? { type: "card", to, title: title.trim(), text: text.trim() }
        : kind === "prompt"
          ? { type: "prompt", to, text: text.trim() }
          : {
              type: "correctRole",
              to,
              title: title.trim(),
              text: text.trim(),
              reason: reason.trim(),
            };
    if (await run(cmd)) {
      setTitle("");
      setText("");
      setReason("");
      setSent(true);
    }
  };
  return (
    <Block title={t("私密主持操作", "Private actions")} icon="lock">
      <form className="rt-pad" onSubmit={send} onChange={() => setSent(false)}>
        <label>
          {t("操作类型", "Action")}
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="card">
              {t("发送信息卡", "Send an information card")}
            </option>
            <option value="prompt">
              {t("请求玩家答复", "Request a response")}
            </option>
            {v.dealt && (
              <option value="correctRole">
                {t("更正身份", "Correct a private role")}
              </option>
            )}
          </select>
        </label>
        <label>
          {t("接收玩家", "Recipient")}
          <select value={to} onChange={(e) => setTo(e.target.value)} required>
            {!v.players.length && (
              <option value="">{t("等待玩家", "Waiting for players")}</option>
            )}
            {v.players.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {kind !== "prompt" && (
          <label>
            {kind === "card"
              ? t("卡片标题", "Card title")
              : t("更正后的名称", "Corrected role name")}
            <input
              maxLength={80}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </label>
        )}
        <label>
          {kind === "prompt" ? t("问题", "Question") : t("内容", "Contents")}
          <textarea
            maxLength={kind === "prompt" ? 800 : kind === "card" ? 1200 : 1600}
            value={text}
            onChange={(e) => setText(e.target.value)}
            required={kind !== "correctRole"}
            rows={3}
          />
        </label>
        {kind === "correctRole" && (
          <label>
            {t("更正理由（主持记录）", "Reason (moderator record)")}
            <input
              maxLength={240}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        )}
        <button
          disabled={
            busy ||
            !to ||
            !v.dealt ||
            v.result !== null ||
            (kind !== "correctRole" && !text.trim()) ||
            (kind !== "prompt" && !title.trim()) ||
            (kind === "correctRole" && !reason.trim())
          }
        >
          {t("私密发送", "Send privately")}
        </button>
        {!v.dealt && (
          <p className="rt-muted">
            {t("身份发放后启用。", "Available after dealing.")}
          </p>
        )}
        {sent && (
          <p role="status" className="rt-ison">
            {t("已发送", "Sent")}
          </p>
        )}
      </form>
    </Block>
  );
}

function Controls({ v, t, run, busy }: Ui) {
  const [phase, setPhase] = useState(""),
    [question, setQuestion] = useState(""),
    [result, setResult] = useState(""),
    [id, setId] = useState(""),
    [status, setStatus] = useState(""),
    [reason, setReason] = useState("");
  const selected = v.players.some((p) => p.id === id)
    ? id
    : v.players[0]?.id || "";
  const move = (idx: number, delta: number) => {
    const order = v.players.map((p) => p.id);
    [order[idx], order[idx + delta]] = [order[idx + delta], order[idx]];
    return run({ type: "seat", order });
  };
  const active = v.dealt && !v.result,
    phaseOK = active && !v.poll?.open;
  return (
    <div className="rt-columns">
      <div className="rt-stack">
        <Block title={t("阶段与投票", "Phases & polls")} icon="ballot">
          <div className="rt-pad">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (await run({ type: "phase", name: phase.trim() }))
                  setPhase("");
              }}
            >
              <label>
                {t("下一阶段名称", "Next phase name")}
                <input
                  maxLength={80}
                  placeholder={t("例如：第一轮讨论", "e.g. First discussion")}
                  value={phase}
                  onChange={(e) => setPhase(e.target.value)}
                  required
                />
              </label>
              <button disabled={busy || !phaseOK || !phase.trim()}>
                {t("推进阶段", "Advance phase")}
              </button>
            </form>
            <hr />
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (await run({ type: "poll", question: question.trim() }))
                  setQuestion("");
              }}
            >
              <label>
                {t("赞成 / 反对议题", "Yes/no question")}
                <input
                  maxLength={240}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  required
                />
              </label>
              <button
                disabled={busy || !phaseOK || !v.phase || !question.trim()}
              >
                {t("发起投票", "Open a poll")}
              </button>
            </form>
            {v.poll?.open && (
              <p className="rt-muted">
                {t(
                  "请先在桌面结束当前投票。",
                  "Close the current ballot on the table first.",
                )}
              </p>
            )}
          </div>
        </Block>
        <Block title={t("席位管理", "Seat management")} icon="table">
          <div className="rt-pad">
            {!v.dealt && (
              <button
                disabled={busy}
                onClick={() => run({ type: "lock", locked: !v.locked })}
              >
                {v.locked
                  ? t("开放入座", "Unlock seats")
                  : t("锁定入座", "Lock seats")}
              </button>
            )}
            {v.players.map((p, i) => (
              <div key={p.id} className="rt-edit-seat">
                <strong>
                  {i + 1} · {p.name}
                </strong>
                {!v.dealt && (
                  <>
                    <div className="rt-actions">
                      <button
                        title={t("向前移动", "Move earlier")}
                        aria-label={
                          t("向前移动", "Move earlier") + " " + p.name
                        }
                        disabled={busy || i === 0}
                        onClick={() => move(i, -1)}
                      >
                        ↑
                      </button>
                      <button
                        title={t("向后移动", "Move later")}
                        aria-label={t("向后移动", "Move later") + " " + p.name}
                        disabled={busy || i === v.players.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        ↓
                      </button>
                    </div>
                    <Guard
                      t={t}
                      busy={busy}
                      label={t("移除", "Remove")}
                      detail={t(
                        "移除该席位并撤销凭据？",
                        "Remove this seat and revoke its access?",
                      )}
                      act={() => run({ type: "remove", id: p.id })}
                    />
                  </>
                )}
              </div>
            ))}
          </div>
        </Block>
      </div>
      <div className="rt-stack">
        <Block
          title={t("公开状态与裁定", "Public status & rulings")}
          icon="pen"
        >
          <form
            className="rt-pad"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await run({
                  type: "status",
                  id: selected,
                  status: status.trim(),
                  reason: reason.trim(),
                })
              ) {
                setStatus("");
                setReason("");
              }
            }}
          >
            <label>
              {t("席位", "Seat")}
              <select
                value={selected}
                required
                onChange={(e) => setId(e.target.value)}
              >
                {v.players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("公开标记（留空清除）", "Public label (blank to clear)")}
              <input
                maxLength={48}
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              />
            </label>
            <label>
              {t("主持人私有理由", "Private reason")}
              <input
                maxLength={240}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <button disabled={busy || !selected || !active || !reason.trim()}>
              {t("记录裁定", "Save ruling")}
            </button>
            {v.audit.length > 0 && (
              <details>
                <summary>
                  {t("查看私有裁定记录", "View private audit log")} (
                  {v.audit.length})
                </summary>
                {v.audit
                  .slice()
                  .reverse()
                  .map((a) => (
                    <p className="rt-entry" key={a.id}>
                      <strong>{author(v, a.to)}</strong> ·{" "}
                      {a.text || t("已清除", "Cleared")}
                      <br />
                      {a.reason}
                    </p>
                  ))}
              </details>
            )}
          </form>
        </Block>
        <Block title={t("结束与重开", "Round & room")}>
          <div className="rt-pad">
            <label>
              {t("本局公开结果", "Public outcome")}
              <input
                maxLength={500}
                value={result}
                onChange={(e) => setResult(e.target.value)}
              />
            </label>
            <Guard
              t={t}
              busy={busy || !result.trim() || !phaseOK || !v.phase}
              label={t("结束本局", "End round")}
              detail={
                t(
                  "公布结果并结束本局？",
                  "Announce this outcome and end this round?",
                ) +
                " " +
                result
              }
              act={() => run({ type: "end", result: result.trim() })}
            />
            <hr />
            {v.dealt && (
              <Guard
                t={t}
                busy={busy}
                label={t("同房重开", "Start another round")}
                detail={t(
                  "清空本局身份、聊天、投票与记录，保留席位？",
                  "Clear this round’s roles, chats, votes and history and keep the same seats?",
                )}
                act={() => run({ type: "reset" })}
              />
            )}
            <Guard
              t={t}
              busy={busy}
              label={t("关闭房间", "Close room")}
              detail={t(
                "所有席位都将无法再次进入。关闭此房间？",
                "All seats will lose access. Close this room?",
              )}
              act={() => run({ type: "close" })}
            />
          </div>
        </Block>
      </div>
    </div>
  );
}

function Chat({
  v,
  t,
  run,
  busy,
  lang,
  channel,
  setChannel,
  unread,
}: Ui & {
  lang: Language;
  channel: string;
  setChannel: (id: string) => void;
  unread: (id: string) => number;
}) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const box = useRef<HTMLDivElement>(null);
  const options = [
    { id: "public", name: t("公共讨论", "Public discussion") },
    ...(v.hostId === v.me
      ? []
      : [
          { id: v.hostId, name: v.hostName + " · " + t("主持人", "Moderator") },
        ]),
    ...v.players.filter((p) => p.id !== v.me),
  ];
  const msgs = v.messages.filter((m) =>
    channel === "public"
      ? m.to === null
      : (m.to === channel && m.from === v.me) ||
        (m.from === channel && m.to === v.me),
  );
  const tail = msgs[msgs.length - 1]?.id;
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [channel, tail]);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = (draft[channel] || "").trim();
    if (!text) return;
    if (
      await run({
        type: "chat",
        to: channel === "public" ? null : channel,
        text,
      })
    )
      setDraft((p) => ({ ...p, [channel]: "" }));
  };
  const title =
    options.find((o) => o.id === channel)?.name || t("聊天", "Chat");
  return (
    <div className="rt-chat-grid">
      <Block title={t("聊天频道", "Channels")} icon="chat">
        <div className="rt-channels">
          {options.map((o) => (
            <button
              type="button"
              aria-pressed={channel === o.id}
              onClick={() => setChannel(o.id)}
              key={o.id}
            >
              <span className="rt-channel-icon">
                {o.id === "public" ? "#" : avatar(o.name)}
              </span>
              <span>{o.name}</span>
              {unread(o.id) > 0 && <b>{unread(o.id)}</b>}
            </button>
          ))}
        </div>
      </Block>
      <Block
        title={title}
        aside={
          <Tag>
            {channel === "public"
              ? t("全房可见", "Room-wide")
              : t("仅双方可见", "Private")}
          </Tag>
        }
      >
        <div className="rt-chat-log" ref={box} role="log" aria-label={title}>
          {!msgs.length && (
            <p className="rt-empty">
              {channel === "public"
                ? t("还没有公开发言。", "No public messages yet.")
                : t("还没有私聊消息。", "No direct messages yet.")}
            </p>
          )}
          {msgs.map((m) => (
            <article
              key={m.id}
              className={"rt-bubble " + (m.from === v.me ? "mine" : "")}
            >
              <div>
                <strong>{author(v, m.from)}</strong>
                <time>{stamp(m.at, lang === "en")}</time>
              </div>
              <p>{m.text}</p>
            </article>
          ))}
        </div>
        <form className="rt-compose" onSubmit={send}>
          <label>
            {channel === "public"
              ? t("发送到公共讨论", "Message the room")
              : t("私信给", "Message to") + " " + title}
            <textarea
              value={draft[channel] || ""}
              maxLength={800}
              rows={2}
              required
              onChange={(e) =>
                setDraft((p) => ({ ...p, [channel]: e.target.value }))
              }
            />
          </label>
          <button
            className="rt-primary"
            disabled={busy || !(draft[channel] || "").trim()}
          >
            {t("发送", "Send")}
          </button>
        </form>
      </Block>
    </div>
  );
}

function Recovery({ code, t }: { code: string; t: Txt }) {
  const [shown, setShown] = useState(false);
  const close = useCallback(() => setShown(false), []);
  useScreenCover(close);
  return (
    <Block title={t("席位恢复", "Seat recovery")} icon="lock">
      <div className="rt-pad">
        <p className="rt-muted">
          {t(
            "换设备时，在大厅选择恢复席位，输入房间码和你的私密恢复码。恢复成功后旧设备将退出。",
            "To move devices, select seat recovery in the lobby. Use the room code and your private recovery key. Transferring signs out the old device.",
          )}
        </p>
        <button type="button" onClick={() => setShown((s) => !s)}>
          {shown
            ? t("遮挡恢复码", "Hide recovery key")
            : t("查看我的恢复码", "Reveal my recovery key")}
        </button>
        {shown && (
          <label>
            {t(
              "仅本人保管，请勿发送到聊天",
              "Keep private. Do not share in chat.",
            )}
            <input
              readOnly
              value={getSession(code)?.token || ""}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
        )}
      </div>
    </Block>
  );
}
