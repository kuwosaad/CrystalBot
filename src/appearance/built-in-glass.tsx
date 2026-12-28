import { useSettings } from "@get-bb/plugin-sdk/app";
import { createPortal } from "react-dom";
import { keys } from "../../plugins/liquid-glass/choices";
import { GlassStyle } from "../../plugins/liquid-glass/glass";
import { companionsContract } from "../interface/companions";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { pausedFocusGlass } from "./glass-contract";
import { crystalBotSettingsContract } from "../settings/preferences";

const everySurface = Object.fromEntries(keys.map(key => [key, true]));

function useGlassPaint() {
  const { values } = useSettings();
  const { data: installed } = useSharedNullRpcQuery(companionsContract, "installedCompanions");
  const { data: paint } = useSharedNullRpcQuery(crystalBotSettingsContract, "glassPaint");
  const builtIn = installed?.glass === false;
  const enabled = builtIn ? values?.liquidGlass === true : installed?.glass === true && paint?.companionOn === true;
  return { builtIn, enabled, paint, companion: installed?.glass === true };
}

/** Advertise the paint contract to old and new Glass companions. */
export function GlassHost() {
  const { enabled, companion } = useGlassPaint();
  return createPortal(<>
    <meta name="hotz-glass-host" content={enabled ? "1" : "0"} />
    {!enabled && companion && <style>{pausedFocusGlass}</style>}
  </>, document.head);
}

export function BuiltInGlass() {
  const { builtIn, enabled, paint } = useGlassPaint();
  return <GlassStyle values={builtIn && enabled && paint ? { ...everySurface, ...paint.choices } : undefined} />;
}
