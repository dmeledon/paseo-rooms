import { mkdirSync, readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  type AgentToolContext,
  defineAgentTool,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { type AgentInfo, type Room, Rooms, resolveAgent, type Send } from "./server/rooms";
import { roomsAct, roomsWatch } from "./shared/rooms";

type Paseo = AgentToolContext["paseo"];

const dir = path.join(
  process.env.PASEO_HOME?.trim() || path.join(homedir(), ".paseo"),
  "plugin-data",
  "paseo-rooms",
);
const file = path.join(dir, "state.json");

function load(): Room[] {
  try {
    return JSON.parse(readFileSync(file, "utf8")).rooms;
  } catch {
    return [];
  }
}

// ponytail: a steer is real time but is lost if the recipient's turn is interrupted before
// it reads the message. Switch to "queue" if delivery must be guaranteed over being prompt.
const sender =
  (paseo: Paseo): Send =>
  async (agentId, text) => {
    await paseo.agents.ref(agentId).send(text, { activeTurnBehavior: "steer" });
  };

async function listAgents(paseo: Paseo): Promise<AgentInfo[]> {
  const all: AgentInfo[] = [];
  let cursor: string | null = null;
  do {
    const { entries, pageInfo } = await paseo.agents.list({
      page: cursor ? { limit: 200, cursor } : { limit: 200 },
    });
    for (const { agent } of entries) all.push({ id: agent.id, title: agent.title ?? null });
    cursor = (pageInfo.hasMore ? pageInfo.nextCursor : null) as string | null;
  } while (cursor);
  return all;
}

export default function contribute(server: PluginServerContext) {
  const listeners = new Set<() => void>();
  let writing = Promise.resolve();
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const rooms: Rooms = new Rooms(load(), {
    changed() {
      // ponytail: the whole state is rewritten on every change. Move transcripts to an
      // append-only file per room if they grow large.
      const json = JSON.stringify({ rooms: rooms.rooms });
      writing = writing
        .then(async () => {
          await writeFile(`${file}.tmp`, json, { mode: 0o600 });
          await rename(`${file}.tmp`, file);
        })
        .catch((error) => console.error("paseo-rooms: could not save state", error));
      for (const listener of listeners) listener();
    },
    notify(room, title, body) {
      server.notifications
        .send({ title, body, open: { type: "screen", screenId: "rooms", params: { room: room.id } } })
        .catch((error) => console.error("paseo-rooms: could not notify", error));
    },
  });

  const roomStart = defineAgentTool({
    name: "room_start",
    description:
      "Create a chat room with other agents and the user, then post the opening message, which wakes every member. Use it when the user asks you to start a room, or to talk something through with other agents.",
    input: z.object({
      name: z.string().trim().min(1).max(60).describe("Short room name"),
      members: z
        .array(z.string().min(1))
        .min(1)
        .describe("The other agents: agent IDs or titles. A unique part of a title is enough."),
      message: z
        .string()
        .trim()
        .min(1)
        .describe("Opening message: what the room is for and what you want from the members"),
    }),
    async execute({ name, members, message }, { agent, paseo }) {
      const others = (await listAgents(paseo)).filter((a) => a.id !== agent.id);
      const picked = new Map(members.map((query) => resolveAgent(query, others)).map((a) => [a.id, a]));
      const room = rooms.create(name, [{ id: agent.id, title: agent.title }, ...picked.values()]);
      const me = room.members[0];
      await rooms.post(sender(paseo), room, me, message, { wakeAll: true });
      const handles = room.members.slice(1).map((m) => `@${m.handle} (${m.title})`);
      return {
        text: `Started room "${room.name}". You are @${me.handle}. Members woken: ${handles.join(", ")}. Their posts reach you as messages when they mention you; call room_read to check. The user reads and posts in the Rooms screen as @human.`,
      };
    },
  });

  const roomPost = defineAgentTool({
    name: "room_post",
    description:
      "Post a message to a chat room you are a member of. Mention @handle (or @all) to wake members; @human notifies the user. A post with no mention wakes nobody.",
    input: z.object({
      room: z.string().optional().describe("Room name. Optional when you are in only one room."),
      message: z.string().trim().min(1),
    }),
    async execute({ room: ref, message }, { agent, paseo }) {
      const { room, member } = rooms.forAgent(agent.id, ref);
      const missed = rooms.unread(room, member);
      const woken = await rooms.post(sender(paseo), room, member, message);
      const outcome =
        room.paused !== "no"
          ? "The room is paused, so nobody was woken."
          : woken.length > 0
            ? `Woke ${woken.map((h) => `@${h}`).join(", ")}.`
            : "Woke nobody: no member was mentioned.";
      return {
        text: [`Posted to "${room.name}". ${outcome}`, ...(missed ? ["Posted before yours:", missed] : [])].join("\n"),
      };
    },
  });

  const roomRead = defineAgentTool({
    name: "room_read",
    description: "Read the latest messages and the member list of a chat room you are a member of.",
    input: z.object({
      room: z.string().optional().describe("Room name. Optional when you are in only one room."),
      limit: z.number().int().min(1).max(200).optional().describe("Messages to return. Default 30."),
    }),
    execute({ room: ref, limit }, { agent }) {
      const { room, member } = rooms.forAgent(agent.id, ref);
      return { text: rooms.read(room, member, limit) };
    },
  });

  // Every agent gets the tools, so joining a room never needs a session reopen.
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    return { ...request, tools: [...request.tools, roomStart, roomPost, roomRead] };
  });

  server.addHook("agent.archive.after", async ({ agent }) => {
    for (const room of rooms.rooms) rooms.removeMember(room.id, agent.id);
  });

  server.handle(roomsWatch, (_input, { push, signal }) => {
    const listener = () => void push({ rooms: rooms.view() });
    listeners.add(listener);
    signal.addEventListener("abort", () => listeners.delete(listener));
    listener();
  });

  server.handle(roomsAct, async (input, { paseo }) => {
    const send = sender(paseo);
    switch (input.type) {
      case "create":
        rooms.create(input.name);
        break;
      case "remove":
        rooms.remove(input.roomId);
        break;
      case "addMember": {
        // Looked up by ID instead of in the list, so a pasted ID works however many agents the host has.
        const id = input.agentId.trim();
        const got = await paseo.agents
          .ref(id)
          .refresh()
          .catch(() => null);
        if (!got) throw new Error(`No agent on this host has the ID "${id}".`);
        if (got.agent.archivedAt) throw new Error(`"${got.agent.title ?? id}" is archived.`);
        await rooms.addMember(send, input.roomId, { id: got.agent.id, title: got.agent.title ?? null });
        break;
      }
      case "removeMember":
        rooms.removeMember(input.roomId, input.agentId);
        break;
      case "post":
        await rooms.post(send, rooms.byId(input.roomId), null, input.text);
        break;
      case "setPaused":
        await rooms.setPaused(send, input.roomId, input.paused);
        break;
    }
    return { ok: true as const };
  });

  return async () => {
    listeners.clear();
    await writing;
  };
}
