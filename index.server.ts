import type { PluginServerContext } from "@getpaseo/plugin/server";
import { SpeedService } from "./server/speed-service";
import { speedReadRpc, tokenSpeedSettings } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(tokenSpeedSettings);
  const service = new SpeedService();

  server.handle(speedReadRpc, (input, { paseo }) => service.read(input.agentId, paseo));

  return () => {
    service.clear();
  };
}
