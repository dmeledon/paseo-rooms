import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { RoomsScreen } from "./client/rooms";

function RoomsItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="MessagesSquare"
      active={currentScreen?.screenId === "rooms"}
      onPress={() => openScreen({ screenId: "rooms" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "rooms", title: "Rooms", Component: RoomsScreen });
  client.addSidebarHeaderItem({ id: "rooms", title: "Rooms", Component: RoomsItem });
  return () => {};
}
