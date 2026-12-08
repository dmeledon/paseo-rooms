// Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { BUDGET, Rooms, mentions, resolveAgent, slug } from "../server/rooms.ts";

function setup() {
  const sent: { to: string; text: string }[] = [];
  const notes: string[] = [];
  const rooms = new Rooms([], { changed() {}, notify: (_room, title) => void notes.push(title) });
  const send = async (to: string, text: string) => void sent.push({ to, text });
  const room = rooms.create("design", [
    { id: "a1", title: "Implementer" },
    { id: "b2", title: "Reviewer" },
    { id: "c3", title: "Reviewer" },
  ]);
  return { rooms, room, send, sent, notes };
}

test("handles are slugs, unique within a room", () => {
  const { room } = setup();
  assert.deepEqual(
    room.members.map((m) => m.handle),
    ["implementer", "reviewer", "reviewer-2"],
  );
  assert.equal(slug("  Fix: the *thing*, please, and then some more words"), "fix-the-thing-please");
  assert.equal(slug(null), "agent");
  assert.deepEqual([...mentions("hi @Reviewer-2 and @all, not mail@x")].sort(), ["all", "reviewer-2", "x"]);
});

test("an agent's post wakes only the members it mentions", async () => {
  const { rooms, room, send, sent } = setup();
  const [impl] = room.members;
  assert.deepEqual(await rooms.post(send, room, impl, "no mention"), []);
  assert.deepEqual(await rooms.post(send, room, impl, "@reviewer look"), ["reviewer"]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "b2");
  // The woken member also receives the earlier message it was not woken for.
  assert.match(sent[0].text, /@implementer: no mention\n@implementer: @reviewer look/);
  // Nothing new for that member afterwards; the other one still has both.
  assert.equal(rooms.unread(room, room.members[1]), null);
  assert.match(rooms.unread(room, room.members[2]) ?? "", /no mention/);
});

test("the user's post wakes everyone, or only those mentioned", async () => {
  const { rooms, room, send, sent } = setup();
  assert.deepEqual(await rooms.post(send, room, null, "hello"), ["implementer", "reviewer", "reviewer-2"]);
  assert.deepEqual(await rooms.post(send, room, null, "@reviewer-2 you"), ["reviewer-2"]);
  assert.equal(sent.length, 4);
});

test("the budget pauses a room until the user posts", async () => {
  const { rooms, room, send, sent, notes } = setup();
  const [impl] = room.members;
  for (let i = 0; i < BUDGET; i++) await rooms.post(send, room, impl, `@reviewer ${i}`);
  assert.equal(room.paused, "no");
  assert.equal(sent.length, BUDGET);
  assert.deepEqual(await rooms.post(send, room, impl, "@reviewer one too many"), []);
  assert.equal(room.paused, "budget");
  assert.equal(sent.length, BUDGET);
  assert.equal(notes.length, 1);
  await rooms.post(send, room, null, "carry on");
  assert.equal(room.paused, "no");
  // The members get the message that tripped the budget along with the user's.
  assert.match(sent.at(-2)!.text, /one too many/);
});

test("a manual pause holds messages and resume hands them over", async () => {
  const { rooms, room, send, sent } = setup();
  await rooms.setPaused(send, room.id, true);
  assert.deepEqual(await rooms.post(send, room, null, "while paused"), []);
  assert.equal(sent.length, 0);
  await rooms.setPaused(send, room.id, false);
  assert.equal(sent.length, 3);
});

test("a failed delivery is reported in the room", async () => {
  const { rooms, room } = setup();
  await rooms.post(async () => Promise.reject(new Error("agent closed")), room, null, "@reviewer hi");
  assert.match(room.messages.at(-1)!.text, /Could not reach @reviewer: agent closed/);
});

test("an agent names its room only when it is in several", () => {
  const { rooms, room } = setup();
  assert.equal(rooms.forAgent("a1").room, room);
  rooms.create("second", [{ id: "a1", title: "Implementer" }]);
  assert.throws(() => rooms.forAgent("a1"), /Name the room/);
  assert.equal(rooms.forAgent("a1", "Second").room.name, "second");
  assert.throws(() => rooms.forAgent("zz"), /Your rooms: none/);
  assert.throws(() => rooms.create("DESIGN"), /already exists/);
});

test("agents resolve by ID, ID prefix, or title", () => {
  const agents = [
    { id: "4207a25d-cb80", title: "Rooms plugin" },
    { id: "9f3c11aa-0001", title: "Firmware review" },
    { id: "9f3c11bb-0002", title: "Firmware tests" },
  ];
  assert.equal(resolveAgent("4207a25d", agents).title, "Rooms plugin");
  assert.equal(resolveAgent("firmware review", agents).id, "9f3c11aa-0001");
  assert.equal(resolveAgent("rooms", agents).id, "4207a25d-cb80");
  assert.throws(() => resolveAgent("firmware", agents), /matches several/);
  assert.throws(() => resolveAgent("nope", agents), /No agent matches/);
});
