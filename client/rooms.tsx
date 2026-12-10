import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginScreenProps, usePaseo, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { Icon, Markdown, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import {
  type ComponentProps,
  type ComponentRef,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { type RoomView, roomsAct, roomsWatch } from "../shared/rooms";

type Act = (input: z.input<typeof roomsAct.input>) => void;

const NO_INPUT = {};
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
// ponytail: an agent's color is its position in the room, so it is unique but shifts when an
// earlier member leaves. Save a color with each member if that matters.
/** One hue per position, stepping by the golden angle and skipping the greens, which are @human's. */
const agentColor = (index: number) => `hsl(${(190 + ((index * 137.5) % 280)) % 360}, 65%, 60%)`;
/** Does the text mention the user? Same rule as the server's mentions(). */
const tagsHuman = (text: string) => /@human(?![a-z0-9-])/i.test(text);
/** Bolds @human so it stands out in a long message. Code is left alone: the asterisks would show. */
const boldHuman = (text: string) =>
  text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/@human(?![a-z0-9-])/gi, "**$&**")))
    .join("");
const MENU_ROW = 36;
const MENU_HEIGHT = 5 * MENU_ROW;
const mentionRow = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 8,
  height: MENU_ROW,
  paddingHorizontal: 12,
};

function useStyles(theme: PluginTheme, compact: boolean) {
  return useMemo(() => {
    const { colors } = theme;
    const pad = compact ? 12 : 16;
    return {
      root: { flex: 1, flexDirection: "row" as const, backgroundColor: colors.surface0 },
      list: {
        width: compact ? undefined : 240,
        flexGrow: compact ? 1 : 0,
        borderRightWidth: compact ? 0 : 1,
        borderColor: colors.border,
      },
      listRow: { paddingHorizontal: pad, paddingVertical: 10 },
      listRowActive: { paddingHorizontal: pad, paddingVertical: 10, backgroundColor: colors.surface2 },
      detail: { flex: 1, minWidth: 0 },
      bar: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingHorizontal: pad,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderColor: colors.border,
      },
      title: { color: colors.foreground, fontSize: 16, fontWeight: "600" as const, flexGrow: 1 },
      text: { color: colors.foreground },
      unread: { color: colors.foreground, fontWeight: "700" as const },
      muted: { color: colors.foregroundMuted },
      empty: { color: colors.foregroundMuted, padding: pad, lineHeight: 20 },
      chip: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: colors.surface1,
      },
      button: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
      },
      primary: {
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 6,
        backgroundColor: colors.accent,
      },
      primaryText: { color: colors.accentForeground, fontWeight: "600" as const },
      transcript: { flex: 1 },
      transcriptBody: { padding: pad, gap: 10 },
      from: { color: colors.foreground, fontWeight: "600" as const },
      fromHuman: { color: colors.accent, fontWeight: "600" as const },
      // A message that mentions the user: a bar in the user's color down its left edge.
      forHuman: { borderLeftWidth: 3, borderLeftColor: colors.accent, paddingLeft: 8 },
      composer: {
        flexDirection: "row" as const,
        gap: 8,
        padding: pad,
        borderTopWidth: 1,
        borderColor: colors.border,
      },
      input: {
        flex: 1,
        minWidth: 0,
        color: colors.foreground,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
      },
      banner: { paddingHorizontal: pad, paddingVertical: 8, backgroundColor: colors.surface1 },
      // Floats over the transcript, above the message box, like the agent message box's menu.
      mentions: {
        position: "absolute" as const,
        bottom: "100%" as const,
        left: pad,
        right: pad,
        maxHeight: MENU_HEIGHT,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 8,
        backgroundColor: colors.surface1,
      },
      mention: { ...mentionRow },
      mentionActive: { ...mentionRow, backgroundColor: colors.surface2 },
      mentionTitle: { color: colors.foregroundMuted, flexShrink: 1 },
      picker: { padding: pad, gap: 8, borderBottomWidth: 1, borderColor: colors.border },
      pickerInput: { flexDirection: "row" as const },
      pickerList: { maxHeight: 240 },
      pickerGroup: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingTop: 10,
        paddingBottom: 2,
      },
      pickerRow: { flexDirection: "row" as const, gap: 8, paddingLeft: 18, paddingRight: 10, paddingVertical: 8 },
    };
  }, [theme, compact]);
}

type Styles = ReturnType<typeof useStyles>;

function Button({
  label,
  onPress,
  styles,
  primary,
}: {
  label: string;
  onPress(): void;
  styles: Styles;
  primary?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" style={primary ? styles.primary : styles.button} onPress={onPress}>
      <Text style={primary ? styles.primaryText : styles.text}>{label}</Text>
    </Pressable>
  );
}

function Line({
  theme,
  styles,
  value,
  onChangeText,
  onSubmit,
  onEnter = onSubmit,
  onKeyPress,
  inputRef,
  placeholder,
  submitLabel,
}: {
  theme: PluginTheme;
  styles: Styles;
  value: string;
  onChangeText(text: string): void;
  onSubmit(): void;
  onEnter?(): void;
  onKeyPress?: ComponentProps<typeof TextInput>["onKeyPress"];
  inputRef?: RefObject<ComponentRef<typeof TextInput> | null>;
  placeholder: string;
  submitLabel: string;
}) {
  return (
    <View style={styles.composer}>
      <TextInput
        ref={inputRef}
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onEnter}
        onKeyPress={onKeyPress}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel={placeholder}
        submitBehavior="submit"
        // The web input ignores submitBehavior and drops focus on Enter unless this is set too.
        blurOnSubmit={false}
      />
      <Button label={submitLabel} onPress={onSubmit} styles={styles} primary />
    </View>
  );
}

type Page = { limit: number; cursor?: string };

async function everyPage<T>(
  fetch: (page: Page) => Promise<{ entries: T[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  do {
    const result = await fetch(cursor ? { limit: 200, cursor } : { limit: 200 });
    all.push(...result.entries);
    cursor = result.pageInfo.hasMore ? result.pageInfo.nextCursor : null;
  } while (cursor);
  return all;
}

function AgentPicker({
  room,
  act,
  theme,
  styles,
}: {
  room: RoomView;
  act: Act;
  theme: PluginTheme;
  styles: Styles;
}) {
  const paseo = usePaseo();
  const [query, setQuery] = useState("");
  const agents = useQuery({
    queryKey: ["paseo-rooms", "agents"],
    async queryFn() {
      const [agentEntries, workspaces] = await Promise.all([
        everyPage((page) => paseo.agents.list({ page })),
        everyPage((page) => paseo.workspaces.list({ page })),
      ]);
      return {
        agents: agentEntries.map(({ agent }) => ({
          id: agent.id,
          title: agent.title ?? agent.id,
          workspaceId: agent.workspaceId ?? null,
        })),
        workspaces: workspaces.map((w) => ({
          id: w.id,
          label: w.title ?? w.name,
          project: w.projectCustomName ?? w.projectDisplayName,
          pinned: Boolean(w.pinnedAt),
        })),
      };
    },
  });
  const members = new Set(room.members.map((m) => m.agentId));
  const q = query.trim().toLowerCase();
  const known = new Set(agents.data?.workspaces.map((w) => w.id));
  const choices = (agents.data?.agents ?? [])
    .filter((a) => !members.has(a.id) && (a.title.toLowerCase().includes(q) || a.id.toLowerCase().startsWith(q)))
    .sort((a, b) => a.title.localeCompare(b.title));
  // Pinned workspaces first, then by name; agents whose workspace is not listed go last.
  const groups = [
    ...(agents.data?.workspaces ?? [])
      .slice()
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.label.localeCompare(b.label)),
    { id: null, label: "Other agents", project: "", pinned: false },
  ]
    .map((workspace) => ({
      workspace,
      agents: choices.filter((a) =>
        workspace.id ? a.workspaceId === workspace.id : !known.has(a.workspaceId ?? ""),
      ),
    }))
    .filter((group) => group.agents.length > 0);
  const add = (agentId: string) => {
    act({ type: "addMember", roomId: room.id, agentId });
    setQuery("");
  };
  // No listed agent matches: treat the text as an agent ID and let the host look it up.
  const byId = q && agents.isSuccess && choices.length === 0 ? query.trim() : null;
  const submit = () => {
    if (choices.length === 1) add(choices[0].id);
    else if (byId) add(byId);
  };
  return (
    <View style={styles.picker}>
      <View style={styles.pickerInput}>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={submit}
          placeholder="Type a name or paste an agent ID"
          placeholderTextColor={theme.colors.foregroundMuted}
          accessibilityLabel="Find an agent by name or ID"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          submitBehavior="submit"
          blurOnSubmit={false}
        />
      </View>
      {agents.isPending ? <Text style={styles.muted}>Loading agents…</Text> : null}
      {agents.isError ? <Text style={styles.muted}>{agents.error.message}</Text> : null}
      {agents.isSuccess && !q && choices.length === 0 ? (
        <Text style={styles.muted}>Every agent on this host is already in the room.</Text>
      ) : null}
      <ScrollView style={styles.pickerList} keyboardShouldPersistTaps="handled">
        {byId ? (
          <Pressable accessibilityRole="button" style={styles.pickerRow} onPress={() => add(byId)}>
            <Text style={styles.text}>+ Add the agent with ID {byId}</Text>
          </Pressable>
        ) : null}
        {groups.map(({ workspace, agents: inWorkspace }) => (
          <View key={workspace.id ?? "other"}>
            <View
              style={styles.pickerGroup}
              accessibilityLabel={`${workspace.pinned ? "Pinned workspace " : ""}${workspace.label}`}
            >
              {workspace.pinned ? <Icon name="Pin" size={12} color={theme.colors.foregroundMuted} /> : null}
              <Text style={styles.from} numberOfLines={1}>
                {workspace.label}
                {workspace.project ? <Text style={styles.muted}>{`  ${workspace.project}`}</Text> : null}
              </Text>
            </View>
            {inWorkspace.map((agent) => (
              <Pressable
                key={agent.id}
                accessibilityRole="button"
                accessibilityLabel={`Add ${agent.title}`}
                style={styles.pickerRow}
                onPress={() => add(agent.id)}
              >
                <Text style={styles.text} numberOfLines={1}>
                  + {agent.title}
                </Text>
                <Text style={styles.muted}>{agent.id.slice(0, 8)}</Text>
              </Pressable>
            ))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

function Room({
  room,
  act,
  theme,
  styles,
  onBack,
  openAgent,
}: {
  room: RoomView;
  act: Act;
  theme: PluginTheme;
  styles: Styles;
  onBack: (() => void) | null;
  openAgent(agentId: string): void;
}) {
  const [draft, setDraft] = useState("");
  const [picking, setPicking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const toEnd = useCallback(() => scroller.current?.scrollToEnd({ animated: false }), []);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const send = () => {
    if (!draft.trim()) return;
    act({ type: "post", roomId: room.id, text: draft });
    setDraft("");
  };
  // Same keys as the @ menu in the agent message box: it opens above the input with the best
  // match nearest the input, Up/Down move, Enter or Tab pick, Escape closes.
  // ponytail: the menu follows an @word at the end of the draft, not at the caret.
  // Track the selection if editing mentions mid-message matters.
  // Having the room on screen reads its mentions of the user.
  useEffect(() => {
    if (room.mentions > 0) act({ type: "seen", roomId: room.id });
  }, [room.id, room.mentions, act]);
  // A handle that has left the room has no position, so it gets one from its letters.
  const colorOf = (handle: string) => {
    const index = room.members.findIndex((m) => m.handle === handle);
    return agentColor(index >= 0 ? index : [...handle].reduce((sum, c) => sum + c.charCodeAt(0), 0));
  };
  const partial = /(?:^|\s)@([a-z0-9-]*)$/i.exec(draft)?.[1].toLowerCase() ?? null;
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [choice, setChoice] = useState<{ index: number; partial: string } | null>(null);
  // Best match first: the whole handle, then the start of a handle, then any part of the title.
  // With nothing typed yet @all leads; once typing starts, members lead and @all follows.
  const everyone = { handle: "all", title: "Everyone in the room" };
  const members = room.members.map((m) => ({ handle: m.handle, title: m.title }));
  const rank = (o: { handle: string; title: string }) => {
    if (o.handle === partial) return 0;
    if (o.handle.startsWith(partial ?? "")) return 1;
    return o.title.toLowerCase().includes(partial ?? "") ? 2 : -1;
  };
  // Drawn bottom to top, so the best match sits next to the input and is the one selected.
  const mentionable =
    partial === null || dismissed === draft
      ? []
      : (partial ? [...members, everyone] : [everyone, ...members])
          .map((o) => ({ ...o, rank: rank(o) }))
          .filter((o) => o.rank >= 0)
          .sort((x, y) => x.rank - y.rank)
          .reverse();
  const selected =
    choice && choice.partial === partial && choice.index < mentionable.length
      ? choice.index
      : mentionable.length - 1;
  const menu = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => {
    if (selected >= 0) {
      menu.current?.scrollTo({ y: Math.max(0, (selected + 1) * MENU_ROW - MENU_HEIGHT), animated: false });
    }
  }, [selected]);
  const complete = (handle: string) => {
    setDraft(`${draft.slice(0, draft.length - (partial?.length ?? 0))}${handle} `);
    input.current?.focus();
  };
  const enter = () => {
    if (mentionable.length > 0) complete(mentionable[selected].handle);
    else send();
  };
  const onKeyPress: ComponentProps<typeof TextInput>["onKeyPress"] = (event) => {
    if (mentionable.length === 0 || partial === null) return;
    const { key } = event.nativeEvent;
    if (key === "ArrowUp" || key === "ArrowDown") {
      const step = key === "ArrowUp" ? -1 : 1;
      setChoice({ index: (selected + step + mentionable.length) % mentionable.length, partial });
    } else if (key === "Tab") complete(mentionable[selected].handle);
    else if (key === "Escape") setDismissed(draft);
    else return;
    event.preventDefault();
  };
  const paused = room.paused !== "no";

  return (
    <View style={styles.detail}>
      <View style={styles.bar}>
        {onBack ? <Button label="‹ Rooms" onPress={onBack} styles={styles} /> : null}
        <Text style={styles.title} numberOfLines={1}>
          {room.name}
        </Text>
        <Button
          label={paused ? "Resume" : "Pause"}
          onPress={() => act({ type: "setPaused", roomId: room.id, paused: !paused })}
          styles={styles}
        />
        <Button
          label={confirmDelete ? "Confirm delete" : "Delete"}
          onPress={() => (confirmDelete ? act({ type: "remove", roomId: room.id }) : setConfirmDelete(true))}
          styles={styles}
        />
      </View>
      <View style={styles.bar}>
        {room.members.map((member, index) => (
          <View key={member.agentId} style={styles.chip}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open ${member.title}`}
              onPress={() => openAgent(member.agentId)}
            >
              <Text style={{ color: agentColor(index) }}>@{member.handle}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${member.handle} from the room`}
              hitSlop={8}
              onPress={() => act({ type: "removeMember", roomId: room.id, agentId: member.agentId })}
            >
              <Text style={styles.muted}>×</Text>
            </Pressable>
          </View>
        ))}
        <Button label={picking ? "Done" : "+ Add agent"} onPress={() => setPicking(!picking)} styles={styles} />
      </View>
      {picking ? <AgentPicker room={room} act={act} theme={theme} styles={styles} /> : null}
      {paused ? (
        <View style={styles.banner}>
          <Text style={styles.muted}>
            {room.paused === "budget"
              ? "Paused: the agents reached the limit of wake-ups without a message from you. Post or resume to continue."
              : "Paused: messages are recorded, and agents are not woken until you resume."}
          </Text>
        </View>
      ) : null}
      <ScrollView
        ref={scroller}
        style={styles.transcript}
        contentContainerStyle={styles.transcriptBody}
        onContentSizeChange={toEnd}
      >
        {room.messages.length === 0 ? (
          <Text style={styles.muted}>No messages yet. Add agents, then post to wake them.</Text>
        ) : null}
        {room.messages.map((message) =>
          message.kind === "system" ? (
            <Text key={message.seq} style={styles.muted}>
              {message.text}
            </Text>
          ) : (
            <View
              key={message.seq}
              style={message.kind === "agent" && tagsHuman(message.text) ? styles.forHuman : undefined}
            >
              <Text style={message.kind === "human" ? styles.fromHuman : [styles.from, { color: colorOf(message.from) }]}>
                @{message.from}
                <Text style={styles.muted}>
                  {"  "}
                  {new Date(message.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </Text>
              </Text>
              <Markdown>{message.kind === "agent" ? boldHuman(message.text) : message.text}</Markdown>
            </View>
          ),
        )}
      </ScrollView>
      <View>
        {mentionable.length > 0 ? (
          <ScrollView ref={menu} style={styles.mentions} keyboardShouldPersistTaps="handled">
            {mentionable.map((option, index) => (
              <Pressable
                key={option.handle}
                accessibilityRole="button"
                accessibilityLabel={`Mention ${option.handle}, ${option.title}`}
                accessibilityState={{ selected: index === selected }}
                style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) =>
                  hovered || pressed || index === selected ? styles.mentionActive : styles.mention
                }
                onPress={() => complete(option.handle)}
              >
                <Icon name="AtSign" size={14} color={theme.colors.foregroundMuted} />
                <Text style={styles.text} numberOfLines={1}>
                  {option.handle}
                </Text>
                <Text style={styles.mentionTitle} numberOfLines={1}>
                  {option.title}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
      <Line
        theme={theme}
        styles={styles}
        value={draft}
        onChangeText={setDraft}
        onSubmit={send}
        onEnter={enter}
        onKeyPress={onKeyPress}
        inputRef={input}
        placeholder="Message the room. @handle wakes only that member."
        submitLabel="Send"
      />
      </View>
    </View>
  );
}

export function RoomsScreen({ theme, layout, navigation, params }: PluginScreenProps) {
  const styles = useStyles(theme, layout.compact);
  const [rooms, setRooms] = useState<RoomView[] | null>(null);
  const [picked, setPicked] = useState<string | null>(params.room ?? null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const watch = useSubscription(roomsWatch, NO_INPUT, (event) => setRooms(event.rooms));
  const call = useRpc(roomsAct);
  const act: Act = useCallback(
    (input) => {
      setError(null);
      call(input).catch((failure: unknown) =>
        setError(failure instanceof Error ? failure.message : String(failure)),
      );
    },
    [call],
  );
  const openAgent = useCallback((agentId: string) => navigation?.openAgent({ agentId }), [navigation]);
  const create = () => {
    if (!name.trim()) return;
    act({ type: "create", name });
    setName("");
  };

  // A phone shows the list or one room; a wide window shows both and opens the first room.
  const room = rooms?.find((r) => r.id === picked) ?? (layout.compact ? null : (rooms?.[0] ?? null));
  const problem = error ?? (watch.status === "error" ? watch.error.message : null);

  return (
    <View style={styles.root}>
      {!layout.compact || !room ? (
        <View style={styles.list}>
          <ScrollView>
            {problem ? <Text style={styles.empty}>{problem}</Text> : null}
            {rooms?.length === 0 ? (
              <Text style={styles.empty}>
                No rooms yet. Ask an agent to “start a room with” other agents by name, or create one
                here and add agents to it.
              </Text>
            ) : null}
            {rooms?.map((r) => (
              <Pressable
                key={r.id}
                accessibilityRole="button"
                style={r.id === room?.id ? styles.listRowActive : styles.listRow}
                onPress={() => setPicked(r.id)}
              >
                <Text style={r.mentions > 0 ? styles.unread : styles.text} numberOfLines={1}>
                  {r.name}
                </Text>
                <Text style={styles.muted} numberOfLines={1}>
                  {count(r.members.length, "agent")} · {count(r.messages.length, "message")}
                  {r.paused === "no" ? "" : " · paused"}
                  {r.mentions > 0 ? ` · ${count(r.mentions, "mention")}` : ""}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
          <Line
            theme={theme}
            styles={styles}
            value={name}
            onChangeText={setName}
            onSubmit={create}
            placeholder="New room name"
            submitLabel="Create"
          />
        </View>
      ) : null}
      {room ? (
        <Room
          key={room.id}
          room={room}
          act={act}
          theme={theme}
          styles={styles}
          onBack={layout.compact ? () => setPicked(null) : null}
          openAgent={openAgent}
        />
      ) : null}
    </View>
  );
}
