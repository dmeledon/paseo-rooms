import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { RoomView } from "../shared/rooms";

/** The handle agents use to address the user. */
export const HUMAN = "human";

const member = z.object({
  agentId: z.string(),
  handle: z.string(),
  title: z.string(),
  /** How many of the room's messages this member has been shown. */
  cursor: z.number().int().min(0),
});

const message = z.object({
  seq: z.number(),
  from: z.string(),
  /** The posting agent, or null for the user and for system lines. */
  agentId: z.string().nullable(),
  text: z.string(),
  at: z.string(),
});

const room = z.object({
  id: z.string(),
  name: z.string(),
  members: z.array(member),
  messages: z.array(message),
  paused: z.enum(["no", "manual", "budget"]),
  /** Agent-to-agent wake-ups since the user last posted or resumed. */
  deliveries: z.number(),
  /** The `seq` of the last message the user has had on screen. Absent in files from 0.1.1. */
  seen: z.number().default(0),
});

export type Member = z.infer<typeof member>;
export type Message = z.infer<typeof message>;
export type Room = z.infer<typeof room>;

/**
 * Reads saved state. Throws when it is not what this plugin writes.
 * ponytail: checks the shape only. A file edited by hand can still hold duplicate or reserved
 * handles; whoever can write it already has the user's account.
 */
export function parseState(json: string): Room[] {
  return z.object({ rooms: z.array(room) }).parse(JSON.parse(json)).rooms;
}

export interface AgentInfo {
  id: string;
  title: string | null;
}

/**
 * Delivers text to an agent: steers a running turn, wakes an idle agent. `fromAgentId` is the
 * agent whose post caused the delivery; without it the text arrives as the user's own prompt.
 */
export type Send = (agentId: string, text: string, fromAgentId?: string) => Promise<void>;

export interface RoomsDeps {
  /** State changed: persist it and refresh the room screens. */
  changed(): void;
  /** Tell the user something happened in a room they may not be watching. */
  notify(room: Room, title: string, body: string): void;
}

// ponytail: fixed limits. Make them settings if rooms need tuning.
/** Agent-to-agent wake-ups allowed before the room pauses and waits for the user. */
export const BUDGET = 30;
/** Most messages put into one delivery or one room_read. */
const UNREAD_CAP = 30;
/** Most messages per room sent to a room screen. */
const VIEW_CAP = 300;
/** Most agents in a room. */
export const MEMBERS_MAX = 30;
/** Most rooms on the host. */
const ROOMS_MAX = 50;
/** Messages kept per room. Older ones are dropped. */
export const KEEP = 500;
/** Rooms agents may start before the user posts or resumes in any room. */
export const STARTS = 10;

export function slug(title: string | null): string {
  const base = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
    .replace(/-+$/, "");
  return base || "agent";
}

/** Lower-cased handles mentioned with `@` in the text. */
export function mentions(text: string): Set<string> {
  return new Set(Array.from(text.matchAll(/@([a-z0-9][a-z0-9-]*)/gi), (m) => m[1].toLowerCase()));
}

/** Finds the one agent a name or ID refers to, or throws with the candidates. */
export function resolveAgent(query: string, agents: AgentInfo[]): AgentInfo {
  const q = query.trim().replace(/^@/, "").toLowerCase();
  const title = (a: AgentInfo) => (a.title ?? "").toLowerCase();
  const tiers: ((a: AgentInfo) => boolean)[] = [
    (a) => a.id.toLowerCase() === q,
    (a) => q.length >= 6 && a.id.toLowerCase().startsWith(q),
    (a) => title(a) === q,
    (a) => q.length > 0 && title(a).includes(q),
  ];
  const describe = (list: AgentInfo[]) =>
    list
      .slice(0, 20)
      .map((a) => `${a.id} "${a.title ?? "untitled"}"`)
      .join("; ");
  for (const tier of tiers) {
    const hits = agents.filter(tier);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      throw new Error(`"${query}" matches several agents: ${describe(hits)}. Use an agent ID.`);
    }
  }
  throw new Error(`No agent matches "${query}". Agents: ${describe(agents) || "none"}.`);
}

export class Rooms {
  rooms: Room[];
  private deps: RoomsDeps;
  // ponytail: kept in memory, so reloading the plugin resets it. Save it with the rooms if
  // agents must not get a fresh allowance that way.
  /** Rooms agents have started since the user last posted or resumed in any room. */
  private starts = 0;

  constructor(rooms: Room[], deps: RoomsDeps) {
    this.rooms = rooms;
    this.deps = deps;
  }

  view(): RoomView[] {
    return this.rooms.map((room) => ({
      id: room.id,
      name: room.name,
      paused: room.paused,
      mentions: room.messages.filter(
        (m) => m.agentId && m.seq > room.seen && mentions(m.text).has(HUMAN),
      ).length,
      members: room.members.map(({ agentId, handle, title }) => ({ agentId, handle, title })),
      messages: room.messages.slice(-VIEW_CAP).map(({ seq, from, agentId, text, at }) => ({
        seq,
        from,
        kind: agentId ? ("agent" as const) : from === HUMAN ? ("human" as const) : ("system" as const),
        text,
        at,
      })),
    }));
  }

  byId(roomId: string): Room {
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room) throw new Error("That room no longer exists.");
    return room;
  }

  /** The room an agent means: by name or ID, or its only room when it names none. */
  forAgent(agentId: string, ref?: string): { room: Room; member: Member } {
    const mine = this.rooms.filter((r) => r.members.some((m) => m.agentId === agentId));
    const q = ref?.trim().toLowerCase();
    const picked = q ? mine.filter((r) => r.id === q || r.name.toLowerCase() === q) : mine;
    if (picked.length !== 1) {
      const names = mine.map((r) => `"${r.name}"`).join(", ") || "none";
      throw new Error(
        q
          ? `You are not in a room called "${ref}". Your rooms: ${names}.`
          : `Name the room. Your rooms: ${names}.`,
      );
    }
    const room = picked[0];
    return { room, member: room.members.find((m) => m.agentId === agentId)! };
  }

  /**
   * `by` an agent counts against STARTS: the wake-up budget is per room, so without this
   * agents could keep waking each other by starting new rooms.
   */
  create(name: string, agents: AgentInfo[] = [], by: "user" | "agent" = "user"): Room {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("A room needs a name.");
    // The name is quoted in what agents are sent, so it must not be able to end the quote or the line.
    if (/[\p{Cc}\u2028\u2029"]/u.test(trimmed)) {
      throw new Error("A room name cannot contain line breaks or double quotes.");
    }
    if (this.rooms.length >= ROOMS_MAX) {
      throw new Error(`There are already ${ROOMS_MAX} rooms. The user must delete one first.`);
    }
    if (by === "agent" && this.starts >= STARTS) {
      throw new Error(
        `Agents have started ${STARTS} rooms with no message from @${HUMAN}. Ask the user to post in a room, then try again.`,
      );
    }
    if (this.rooms.some((r) => r.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`A room called "${trimmed}" already exists.`);
    }
    const room: Room = {
      id: randomUUID(),
      name: trimmed,
      members: [],
      messages: [],
      paused: "no",
      deliveries: 0,
      seen: 0,
    };
    for (const agent of agents) this.join(room, agent);
    this.rooms.push(room);
    if (by === "agent") this.starts++;
    this.deps.changed();
    return room;
  }

  /** The user has the room open: its mentions of them are read. */
  markSeen(roomId: string): void {
    const room = this.byId(roomId);
    const last = room.messages.at(-1)?.seq ?? 0;
    if (room.seen === last) return;
    room.seen = last;
    this.deps.changed();
  }

  remove(roomId: string): void {
    this.rooms = this.rooms.filter((r) => r.id !== roomId);
    this.deps.changed();
  }

  /** The user adds an agent. It is told, and receives the recent messages. */
  async addMember(send: Send, roomId: string, agent: AgentInfo): Promise<void> {
    const room = this.byId(roomId);
    if (room.members.some((m) => m.agentId === agent.id)) return;
    const member = this.join(room, agent);
    this.push(room, "system", null, `@${HUMAN} added @${member.handle}.`);
    this.deps.changed();
    if (room.paused === "no") await this.deliver(send, room, [member]);
  }

  removeMember(roomId: string, agentId: string): void {
    const room = this.byId(roomId);
    const member = room.members.find((m) => m.agentId === agentId);
    if (!member) return;
    room.members = room.members.filter((m) => m !== member);
    this.push(room, "system", null, `@${member.handle} left.`);
    this.deps.changed();
  }

  /**
   * Records a message and wakes its audience. The user's posts wake everyone unless they
   * mention members; an agent's posts wake only the members it mentions. Returns the handles
   * that were woken.
   */
  async post(
    send: Send,
    room: Room,
    author: Member | null,
    text: string,
    options: { wakeAll?: boolean } = {},
  ): Promise<string[]> {
    this.push(room, author?.handle ?? HUMAN, author?.agentId ?? null, text);
    const named = mentions(text);
    if (!author) {
      this.starts = 0;
      room.deliveries = 0;
      if (room.paused === "budget") room.paused = "no";
    }
    let targets: Member[] = [];
    if (room.paused === "no") {
      const others = room.members.filter((m) => m !== author);
      const mentioned = others.filter((m) => named.has(m.handle));
      const everyone = options.wakeAll || named.has("all") || (!author && mentioned.length === 0);
      targets = everyone ? others : mentioned;
      if (author) {
        room.deliveries += targets.length;
        if (room.deliveries > BUDGET) {
          targets = [];
          room.paused = "budget";
          const note = `Paused after ${BUDGET} agent-to-agent wake-ups with no message from @${HUMAN}.`;
          this.push(room, "system", null, `${note} Post or resume to continue.`);
          this.deps.notify(room, `Room "${room.name}" paused`, note);
        }
      }
    }
    if (author && named.has(HUMAN)) {
      this.deps.notify(room, `@${author.handle} in "${room.name}"`, text);
    }
    this.deps.changed();
    await this.deliver(send, room, targets, author?.agentId);
    return targets.map((m) => m.handle);
  }

  /** Pausing stops every wake-up. Resuming hands each member what it missed. */
  async setPaused(send: Send, roomId: string, paused: boolean): Promise<void> {
    const room = this.byId(roomId);
    room.paused = paused ? "manual" : "no";
    if (!paused) {
      this.starts = 0;
      room.deliveries = 0;
    }
    this.deps.changed();
    if (!paused) await this.deliver(send, room, room.members);
  }

  /** The latest messages, for room_read. Marks them as seen. */
  read(room: Room, member: Member, limit = UNREAD_CAP): string {
    member.cursor = room.messages.length;
    this.deps.changed();
    return [this.header(room, member), ...room.messages.slice(-limit).map(line)].join("\n");
  }

  /** Messages from others that the member has not been shown, as text. Marks them as seen. */
  unread(room: Room, member: Member): string | null {
    const fresh = room.messages
      .slice(member.cursor)
      .filter((m) => m.agentId !== member.agentId);
    member.cursor = room.messages.length;
    if (fresh.length === 0) return null;
    const omitted = fresh.length - UNREAD_CAP;
    return [
      ...(omitted > 0 ? [`(${omitted} earlier messages omitted. Call room_read to see them.)`] : []),
      ...fresh.slice(-UNREAD_CAP).map(line),
    ].join("\n");
  }

  private header(room: Room, member: Member): string {
    const others = room.members.filter((m) => m !== member).map((m) => `@${m.handle}`);
    const state = room.paused === "no" ? "" : " The room is paused: posts are recorded but wake nobody.";
    return `[Room "${room.name}"] You are @${member.handle}. Members: ${[...others, `@${HUMAN} (the user)`].join(", ")}.${state}`;
  }

  private join(room: Room, agent: AgentInfo): Member {
    if (room.members.length >= MEMBERS_MAX) {
      throw new Error(`A room holds at most ${MEMBERS_MAX} agents.`);
    }
    const taken = new Set([HUMAN, "all", "system", ...room.members.map((m) => m.handle)]);
    const base = slug(agent.title);
    let handle = base;
    for (let n = 2; taken.has(handle); n++) handle = `${base}-${n}`;
    const member: Member = {
      agentId: agent.id,
      handle,
      title: (agent.title ?? agent.id).replace(/\p{Cc}+/gu, " ").slice(0, 80),
      cursor: 0,
    };
    room.members.push(member);
    return member;
  }

  private push(room: Room, from: string, agentId: string | null, text: string): void {
    const seq = (room.messages.at(-1)?.seq ?? 0) + 1;
    room.messages.push({ seq, from, agentId, text, at: new Date().toISOString() });
    const extra = room.messages.length - KEEP;
    if (extra > 0) {
      room.messages.splice(0, extra);
      // Cursors count from the start of the list, so they move with it.
      for (const m of room.members) m.cursor = Math.max(0, m.cursor - extra);
    }
  }

  private async deliver(send: Send, room: Room, targets: Member[], fromAgentId?: string): Promise<void> {
    await Promise.all(
      targets.map(async (member) => {
        const fresh = this.unread(room, member);
        if (!fresh) return;
        const text = [
          this.header(room, member),
          fresh,
          "---",
          `Your normal reply is not shown in the room. To answer, call room_post with room "${room.name}". Mention a member (@handle, or @all) to wake them; a post with no mention is read only when others next look. If you have nothing useful to add, do not post.`,
        ].join("\n");
        try {
          await send(member.agentId, text, fromAgentId);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          this.push(room, "system", null, `Could not reach @${member.handle}: ${reason}`);
        }
      }),
    );
    this.deps.changed();
  }
}

/** Later lines of a message are indented, so its text cannot pass for another speaker's line. */
function line(message: Message): string {
  return `@${message.from}: ${message.text.replace(/\r\n?|[\n\v\f\u0085\u2028\u2029]/g, "\n    ")}`;
}
