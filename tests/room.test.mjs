import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoom, joinRoom, applyCommand, projectRoom } from '../packages/shared/room.ts';

const host = 'host';
const seats = ['seat1', 'seat2', 'seat3', 'seat4', 'seat5'];

function lobby() {
  let room = createRoom('H8K3QP', host, '林');
  for (const id of seats) {
    room = joinRoom(room, id, id);
    room = applyCommand(room, id, { type: 'ready', ready: true });
  }
  return room;
}

const assignments = () => seats.map((to, i) => ({ to, title: '秘密-' + i, text: '私有说明-' + i }));
const view = (room, id) => projectRoom(room, id, [host, ...seats]);
const hostCommand = (room, cmd) => applyCommand(room, host, cmd);
const deal = (room) => hostCommand(room, { type: 'deal', cards: assignments() });
const play = () => hostCommand(deal(lobby()), { type: 'phase', name: 'Round 1' });
const send = (room, from, to, text) => applyCommand(room, from, { type: 'chat', to, text });

test('admission, readiness and ordered seating are checked by the server', () => {
  let room = lobby();
  assert.deepEqual(view(room, host).players.map(p => p.id), seats);
  assert.throws(() => joinRoom(room, 'stranger', 'seat1'));
  assert.throws(() => applyCommand(room, seats[0], { type: 'lock', locked: true }));
  assert.throws(() => hostCommand(room, { type: 'seat', order: [seats[0], ...seats.slice(0, 4)] }));
  const order = [...seats].reverse();
  room = hostCommand(room, { type: 'seat', order });
  assert.deepEqual(view(room, seats[1]).players.map(p => p.id), order);
  room = applyCommand(room, seats[0], { type: 'ready', ready: false });
  assert.throws(() => deal(room));
  const shortRoom = hostCommand(room, {type:'remove', id: seats[0]});
  assert.throws(() => hostCommand(shortRoom, {type:'deal', cards:assignments().slice(1)}));
  room = hostCommand(room, { type: 'lock', locked: true });
  assert.throws(() => joinRoom(room, 'late', 'late'));
});

test('private assignment is visible to exactly the corresponding seat and host', () => {
  const room = deal(lobby());
  for (const [i, id] of seats.entries()) {
    const snapshot = JSON.stringify(view(room, id));
    for (const j of seats.keys()) {
      assert.equal(snapshot.includes('秘密-' + j), i === j);
      assert.equal(snapshot.includes('私有说明-' + j), i === j);
    }
  }
  const moderator = JSON.stringify(view(room, host));
  for (const i of seats.keys()) assert.ok(moderator.includes('秘密-' + i));
  assert.throws(() => deal(room));
  assert.throws(() => joinRoom(room, 'late', 'late'));
});

test('shuffled deal preserves the complete deck and assigns each card once', () => {
  const cards = assignments().map(({ title, text }) => ({ title, text }));
  const room = hostCommand(lobby(), { type: 'deal', cards });
  const dealt = seats.map(id => view(room, id).role.title);
  assert.deepEqual(dealt.sort(), cards.map(card => card.title).sort());
  assert.throws(() => hostCommand(lobby(), { type: 'deal', cards: cards.slice(1) }));
});

test('public chat, host messages and private chat have distinct histories', () => {
  let room = lobby();
  const publicText = '<img src=x onerror=alert(1)>';
  room = send(room, seats[0], null, publicText);
  room = send(room, seats[0], seats[1], 'only Alice and Bob');
  room = send(room, seats[0], host, 'question to host');
  assert.ok(view(room, host).messages.some(m => m.text === publicText));
  for (const seat of [host, ...seats]) {
    const texts = view(room, seat).messages.map(m => m.text);
    assert.equal(texts.includes('only Alice and Bob'), seats.slice(0, 2).includes(seat));
    assert.equal(texts.includes('question to host'), [seats[0], host].includes(seat));
  }
  assert.throws(() => send(room, seats[1], 'missing-seat', 'hello'));
  assert.throws(() => send(room, 'outsider', null, 'hello'));
});

test('poll records one choice per seat, hides running totals, and rejects late votes', () => {
  let room = hostCommand(play(), { type: 'poll', question: 'Proceed?' });
  const pollId = view(room, seats[0]).poll.id;
  const vote = (id, yes) => applyCommand(room, id, { type: 'vote', pollId, yes });
  room = vote(seats[0], true);
  room = vote(seats[0], false);
  room = vote(seats[1], true);
  assert.equal(view(room, seats[0]).poll.myVote, false);
  assert.equal(view(room, seats[2]).poll.myVote, null);
  assert.equal(view(room, seats[1]).poll.yes, null);
  assert.throws(() => vote(host, true));
  assert.throws(() => applyCommand(room, seats[2], { type: 'closePoll', pollId }));
  room = hostCommand(room, { type: 'closePoll', pollId });
  assert.deepEqual([view(room, seats[3]).poll.yes, view(room, seats[3]).poll.no], [1, 1]);
  assert.throws(() => vote(seats[2], true));
});

test('private prompts, replies and host corrections respect recipient boundaries', () => {
  let room = play();
  room = hostCommand(room, { type: 'card', to: seats[0], title: '提示', text: 'A private clue' });
  room = hostCommand(room, { type: 'prompt', to: seats[1], text: 'Private prompt' });
  const id = view(room, seats[1]).prompts[0].id;
  assert.throws(() => applyCommand(room, seats[2], { type: 'answer', id, text: 'fake' }));
  room = applyCommand(room, seats[1], { type: 'answer', id, text: 'Private response' });
  room = hostCommand(room, { type: 'status', id: seats[2], status: '已离场', reason: 'moderator-only correction' });
  for (const seat of [host, ...seats]) {
    const snapshot = JSON.stringify(view(room, seat));
    assert.equal(snapshot.includes('A private clue'), [host, seats[0]].includes(seat));
    assert.equal(snapshot.includes('Private response'), [host, seats[1]].includes(seat));
    assert.equal(snapshot.includes('moderator-only correction'), seat === host);
  }
});

test('ending and resetting rotate the game and purge old secrets for all participants', () => {
  let room = play();
  const gameId = room.gameId;
  room = send(room, seats[0], seats[1], 'past secret');
  room = hostCommand(room, { type: 'end', result: 'Resolved' });
  assert.equal(view(room, seats[3]).result, 'Resolved');
  assert.throws(() => hostCommand(room, { type: 'phase', name: 'continue' }));
  room = hostCommand(room, { type: 'reset' });
  assert.notEqual(gameId, room.gameId);
  for (const seat of [host, ...seats]) {
    const projection = view(room, seat);
    assert.equal(projection.dealt, false);
    assert.equal(projection.result, null);
    assert.equal(projection.players.filter(player => player.ready).length, 0);
    assert.equal(JSON.stringify(projection).includes('past secret'), false);
    assert.equal(JSON.stringify(projection).includes('私有说明'), false);
  }
});

test('removal revokes access and closure rejects new joins', () => {
  let room = hostCommand(lobby(), { type: 'remove', id: seats[0] });
  assert.throws(() => view(room, seats[0]));
  assert.throws(() => send(room, seats[0], null, 'return'));
  assert.equal(view(room, host).players.length, 4);
  room = hostCommand(room, { type: 'close' });
  assert.throws(() => joinRoom(room, 'late', 'late'));

  let populated = play();
  populated = send(populated, seats[1], seats[2], 'direct-message-secret');
  populated = hostCommand(populated, {type:'prompt',to:seats[0],text:'private-question'});
  populated = hostCommand(populated, {type:'status',id:seats[0],status:'custom-label',reason:'audit-secret'});
  const closed = hostCommand(populated, {type:'close'});
  for (const id of [host, ...seats]) {
    const projection = view(closed,id);
    assert.ok(projection.closed);
    const serialized = JSON.stringify(projection);
    for (const text of ['direct-message-secret','private-question','custom-label','audit-secret','私有说明']) {
      assert.equal(serialized.includes(text),false);
    }
  }
});

test('capacity is fifteen player seats plus the moderator', () => {
  let room = createRoom('H8K3QP', host, '主持人');
  for (let i = 1; i <= 15; i++) room = joinRoom(room, 'seat-' + i, '玩家 ' + i);
  assert.equal(view(room, host).players.length, 15);
  assert.throws(() => joinRoom(room, 'extra', '第十六位'));
});

test('private role correction keeps delivered history and moderator-only justification', () => {
  const room = hostCommand(play(), {type:'correctRole',to:seats[0],title:'新身份',text:'revised secret',reason:'host rationale'});
  assert.equal(view(room, seats[0]).role.text, 'revised secret');
  const ownSnapshot = JSON.stringify(view(room, seats[0]));
  assert.ok(ownSnapshot.includes('私有说明-0'));
  assert.ok(!ownSnapshot.includes('host rationale'));
  const other = JSON.stringify(view(room, seats[1]));
  assert.ok(!other.includes('revised secret') && !other.includes('私有说明-0'));
  assert.ok(JSON.stringify(view(room,host).audit).includes('host rationale'));
});
