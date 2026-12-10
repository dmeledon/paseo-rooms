import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

const message = z.object({
  seq: z.number(),
  /** A member handle, "human", or "system". */
  from: z.string(),
  kind: z.enum(["agent", "human", "system"]),
  text: z.string(),
  at: z.string(),
});

const room = z.object({
  id: z.string(),
  name: z.string(),
  members: z.array(z.object({ agentId: z.string(), handle: z.string(), title: z.string() })),
  messages: z.array(message),
  /** "budget": paused by the plugin after too many agent-to-agent wake-ups. */
  paused: z.enum(["no", "manual", "budget"]),
  /** Agent messages that mention the user and arrived since the user last had the room open. */
  mentions: z.number(),
});

export type RoomView = z.infer<typeof room>;

/** Longest room message, in characters. */
export const MESSAGE_MAX = 8000;
const id = z.string().max(100);

// ponytail: every change pushes every room in full. Send deltas if transcripts get long.
export const roomsWatch = defineSubscription({
  name: "rooms.watch",
  input: z.object({}),
  event: z.object({ rooms: z.array(room) }),
});

export const roomsAct = defineRpc({
  name: "rooms.act",
  input: z.discriminatedUnion("type", [
    z.object({ type: z.literal("create"), name: z.string().trim().min(1).max(60) }),
    z.object({ type: z.literal("remove"), roomId: id }),
    z.object({ type: z.literal("addMember"), roomId: id, agentId: id }),
    z.object({ type: z.literal("removeMember"), roomId: id, agentId: id }),
    z.object({ type: z.literal("post"), roomId: id, text: z.string().trim().min(1).max(MESSAGE_MAX) }),
    z.object({ type: z.literal("setPaused"), roomId: id, paused: z.boolean() }),
    z.object({ type: z.literal("seen"), roomId: id }),
  ]),
  output: z.object({ ok: z.literal(true) }),
});
