import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = process.env.TEST_ORIGIN || 'http://localhost:5173';

async function freePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function testBackend(t) {
  if (process.env.TEST_API_URL) return { base: process.env.TEST_API_URL.replace(/\/$/, '') };
  const port = await freePort();
  const persist = await mkdtemp(join(tmpdir(), 'moderator-table-'));
  const executable = resolve(root, 'node_modules/wrangler/bin/wrangler.js');
  assert.ok(existsSync(executable), 'Install locked project dependencies before running the live Worker tests');
  const dir = resolve(root, 'apps/server');
  const base = 'http://127.0.0.1:' + port;
  let proc;

  async function stop() {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    const stopped = once(proc, 'exit');
    proc.kill('SIGTERM');
    await Promise.race([stopped, delay(3000, null, { ref: false })]);
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGKILL');
      await stopped;
    }
  }

  async function start() {
    proc = spawn(process.execPath, [
      executable, 'dev', '--env', 'local', '--local', '--ip', '127.0.0.1', '--port', String(port),
      '--inspector-port', '0', '--persist-to', persist
    ], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
    let logs = '';
    for (const stream of [proc.stdout, proc.stderr]) stream.on('data', b => { logs = (logs + b).slice(-6000); });
    for (let i = 0; i < 200; i++) {
      if (proc.exitCode !== null) throw new Error('Wrangler exited: ' + logs);
      try { if ((await fetch(base + '/health')).ok) return; } catch { /* starting */ }
      await delay(100);
    }
    throw new Error('Worker health check timed out: ' + logs);
  }

  t.after(async () => { await stop(); await rm(persist, { recursive: true, force: true }); });
  await start();
  return { base, restart: async () => { await stop(); await start(); } };
}

async function http(base, path, options = {}) {
  const { method = 'GET', token, data, expected, site = origin } = options;
  const headers = { Origin: site };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (data !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + path, { method, headers, body: JSON.stringify(data) });
  const value = await response.json().catch(() => ({}));
  const status = response.status;
  if (expected !== undefined) assert.equal(status, expected, method + ' ' + path + ' ' + (value.error || ''));
  else assert.ok(response.ok, method + ' ' + path + ' ' + status + ' ' + (value.error || ''));
  return value;
}

async function waitFor(predicate, label) {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return;
    await delay(50);
  }
  assert.fail('Timed out waiting for ' + label);
}

function openWebSocket(base, path, ticket) {
  const url = new URL(base + path + '/ws');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('ticket', ticket);
  return new WebSocket(url, { headers: { Origin: origin } });
}

async function deniedTicket(base, path, ticket) {
  const ws = openWebSocket(base, path, ticket);
  const reason = await Promise.race([
    new Promise(resolve => {
      ws.addEventListener('error', () => resolve('denied'), {once:true});
      ws.addEventListener('open', () => resolve('opened'), {once:true});
    }),
    delay(5000, 'timed out', {ref:false})
  ]);
  if (ws.readyState === WebSocket.OPEN) ws.close(1000);
  assert.equal(reason, 'denied');
}

async function connect(base, path, session) {
  const { ticket } = await http(base, path + '/ticket', { method: 'POST', token: session.token, data: {} });
  assert.ok(ticket);
  const ws = openWebSocket(base, path, ticket);
  const client = { ws, ticket, frames: [], last: null };
  ws.addEventListener('message', e => {
    const { view } = JSON.parse(e.data);
    if (view) { client.frames.push(view); client.last = view; }
  });
  await waitFor(() => client.last, 'authenticated socket snapshot');
  return client;
}

test('one host and five distinct seats complete a private round over HTTP and WebSockets', { timeout: 120000 }, async t => {
  const { base, restart } = await testBackend(t);
  await http(base, '/health');
  const host = await http(base, '/rooms', { method: 'POST', data: { name: 'Moderator' } });
  const path = '/rooms/' + host.code;
  const seat = i => ({ method: 'POST', data: { name: 'Player ' + i } });
  const players = [];
  for (let i = 1; i <= 5; i++) players.push(await http(base, path + '/join', seat(i)));
  const sessions = [host, ...players];
  assert.equal(new Set(sessions.map(s => s.id)).size, 6);
  assert.equal(new Set(sessions.map(s => s.token)).size, 6);

  const clients = [];
  t.after(() => { for (const {ws} of clients) ws.close(); });
  for (const s of sessions) clients.push(await connect(base, path, s));
  await waitFor(() => clients.every(client => client.last.hostOnline && client.last.players.filter(p => p.online).length === 5), 'presence on all 6 independent sockets');
  for (const [i, client] of clients.entries()) assert.equal(client.last.me, sessions[i].id);
  await deniedTicket(base, path, clients[1].ticket);

  const snapshot = async session => (await http(base, path, { token: session.token })).view;
  const makeCommand = (view, command) => ({ gameId: view.gameId, version: view.version, actionId: crypto.randomUUID(), command });
  const execute = (session, body, expected) => http(base, path + '/commands', { method: 'POST', token: session.token, data: body, expected });
  const send = async (session, command) => execute(session, makeCommand(await snapshot(session), command));

  await http(base, path, { token: 'invalid-token', expected: 401 });
  await http(base, path, { token: host.token, expected: 403, site: 'https://unrelated.example' });
  const second = await http(base, '/rooms', { method: 'POST', data: { name: 'Second table' } });
  await http(base, '/rooms/' + second.code, { token: host.token, expected: 401 });
  await http(base, path, { token: second.token, expected: 401 });
  await http(base, '/rooms/' + second.code + '/commands', { method: 'POST', token: second.token, data: makeCommand(second.view, {type:'close'}) });

  const forged = makeCommand(await snapshot(players[2]), { type: 'lock', locked: true, role: 'storyteller', actor: host.id });
  assert.ok((await execute(players[2], forged, 403)).error);
  assert.equal((await snapshot(host)).locked, false);

  const raceVersion = await snapshot(host);
  const readyRace = players.slice(0, 2).map(player => http(base, path + '/commands', {
    method: 'POST', token: player.token, expected: undefined, data: makeCommand(raceVersion, {type:'ready', ready:true})
  }));
  // Either seat may win the version race. The other must resynchronize.
  const outcomes = await Promise.allSettled(readyRace);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  assert.match(outcomes.find(o => o.status === 'rejected').reason.message, /409 stale_version/);

  const dm = 'dm-' + crypto.randomUUID();
  const note = makeCommand(await snapshot(players[0]), { type: 'chat', to: players[1].id, text: dm });
  await execute(players[0], note);
  await execute(players[0], note);
  await waitFor(() => clients[2].last.messages.some(m => m.text === dm), 'private message delivery');
  for (const [i, s] of sessions.entries()) {
    const records = (await snapshot(s)).messages.filter(m => m.text === dm);
    assert.equal(records.length, i === 1 || i === 2 ? 1 : 0);
  }
  for (const s of players) await send(s, { type: 'ready', ready: true });
  const cards = players.map((s, i) => ({ to: s.id, title: 'Seat ' + i, text: 'secret-' + crypto.randomUUID() }));
  await send(host, { type: 'deal', cards });
  await send(host, { type: 'phase', name: 'First round' });
  await send(host, { type: 'poll', question: 'Close the meeting?' });
  const pollId = (await snapshot(players[1])).poll.id;
  const oldGameCommand = makeCommand(await snapshot(players[1]), { type: 'vote', pollId, yes: true });
  await execute(players[1], oldGameCommand);
  await send(players[1], { type: 'vote', pollId, yes: false });
  await send(players[2], { type: 'vote', pollId, yes: true });
  await send(host, { type: 'closePoll', pollId });
  await waitFor(() => clients.every(c => c.last.poll?.open === false), 'the same final tally on all sockets');
  assert.deepEqual(clients.map(c => [c.last.poll.yes, c.last.poll.no]), Array.from({ length: 6 }, () => [1,1]));
  for (const [i, client] of clients.entries()) {
    const wire = JSON.stringify(client.frames);
    assert.equal(wire.includes(dm), i === 1 || i === 2);
    for (const [j, card] of cards.entries()) assert.equal(wire.includes(card.text), i === 0 || i === j + 1);
    for (const s of sessions) assert.equal(wire.includes(s.token), false);
  }

  clients[1].ws.close();
  await waitFor(() => !clients[0].last.players.find(p => p.id === players[0].id).online, 'player disconnect');
  const oldToken = players[0].token;
  const recovered = await http(base, path + '/recover', { method: 'POST', token: oldToken, data: {} });
  assert.equal(recovered.id, players[0].id);
  assert.notEqual(oldToken, recovered.token);
  await http(base, path, { token: oldToken, expected: 401 });
  players[0].token = recovered.token;
  clients[1] = await connect(base, path, players[0]);
  assert.equal(clients[1].last.role.text, cards[0].text);
  assert.ok(clients[1].last.messages.some(m => m.text === dm));

  if (restart) {
    const previous = await snapshot(players[2]);
    // Stop the service with active clients to exercise a process interruption.
    // Each session must authenticate again after the Worker restarts.
    await restart();
    for (const client of clients) client.ws.close();
    for (const [i, s] of sessions.entries()) clients[i] = await connect(base, path, s);
    const restored = await snapshot(players[2]);
    assert.equal(restored.gameId, previous.gameId);
    assert.equal(restored.version, previous.version);
    assert.deepEqual(restored.role, previous.role);
    assert.deepEqual(restored.poll, previous.poll);
    assert.deepEqual(restored.messages, previous.messages);
    await execute(players[0], note);
    assert.equal((await snapshot(players[0])).messages.filter(m => m.text === dm).length, 1);
  }

  await send(host, { type: 'end', result: 'Finished' });
  const reservedTicket = await http(base, path + '/ticket', {method:'POST',token:players[1].token,data:{}});
  await send(host, { type: 'reset' });
  await deniedTicket(base, path, reservedTicket.ticket);
  await waitFor(() => clients.every(c => c.last.gameId !== oldGameCommand.gameId), 'reset propagation');
  await execute(players[1], { ...oldGameCommand, actionId: crypto.randomUUID() }, 409);
  for (const s of sessions) {
    const value = await snapshot(s);
    assert.equal(value.dealt, false);
    const wire = JSON.stringify(value);
    assert.ok(!wire.includes(dm) && cards.every(c => !wire.includes(c.text)));
  }
  await send(host, { type: 'close' });
  await waitFor(() => clients.every(c => c.last.closed), 'terminal snapshot');
  for (const s of sessions) await http(base, path, { token: s.token, expected: 410 });
  await http(base, path + '/join', {...seat(6), expected:410});
});
