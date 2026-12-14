import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./client/i18n";
import { TokenSpeedSettingsScreen } from "./client/settings-screen";
import { SpeedPill } from "./client/speed-pill";

export default function contribute(client: PluginClientContext) {
  const disposePill = client.addComposerPillItem({
    id: "token-speed-pill",
    title: messages.message("pluginTitle"),
    Component: SpeedPill,
  });

  const disposeSettings = client.addSettingsScreen({
    id: "token-speed-settings",
    title: messages.message("pluginTitle"),
    icon: "Zap",
    Component: TokenSpeedSettingsScreen,
  });

  return () => {
    disposePill();
    disposeSettings();
  };
}
