import {
  type PluginClientContext,
  type PluginSidebarItemProps,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { RoomsScreen } from "./client/rooms";
import { type RoomView, roomsWatch } from "./shared/rooms";

const NO_INPUT = {};
const row = { flexDirection: "row" as const, alignItems: "center" as const, gap: 4 };

/** Beside the Rooms row: how many rooms mention the user unread, and how many are paused. */
function RoomsItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const [rooms, setRooms] = useState<RoomView[]>([]);
  useSubscription(roomsWatch, NO_INPUT, (event) => setRooms(event.rooms));
  const mentioned = rooms.filter((r) => r.mentions > 0).length;
  const paused = rooms.filter((r) => r.paused !== "no").length;
  const { colors } = theme;
  return (
    <SidebarRow
      icon="MessagesSquare"
      active={currentScreen?.screenId === "rooms"}
      onPress={() => openScreen({ screenId: "rooms" })}
      trailing={
        mentioned + paused > 0 ? (
          <View style={{ ...row, gap: 8, paddingRight: 8 }}>
            {mentioned > 0 ? (
              <View
                style={row}
                accessibilityLabel={`${mentioned} ${mentioned === 1 ? "room mentions" : "rooms mention"} you`}
              >
                <Icon name="AtSign" size={12} color={colors.accent} />
                <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>{mentioned}</Text>
              </View>
            ) : null}
            {paused > 0 ? (
              <View style={row} accessibilityLabel={`${paused} paused ${paused === 1 ? "room" : "rooms"}`}>
                <Icon name="Pause" size={12} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{paused}</Text>
              </View>
            ) : null}
          </View>
        ) : undefined
      }
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "rooms", title: "Rooms", Component: RoomsScreen });
  client.addSidebarHeaderItem({ id: "rooms", title: "Rooms", Component: RoomsItem });
  return () => {};
}
