import { useSettings } from "@get-bb/plugin-sdk/app";
import { keys } from "../../plugins/hotz-liquid-glass/choices";
import { GlassStyle } from "../../plugins/hotz-liquid-glass/glass";
import { companionsContract } from "../interface/companions";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";

const everySurface = Object.fromEntries(keys.map(key => [key, true]));

/** Glass for a one-plugin install. The standalone plugin owns the look whenever it is installed, even if switched off. */
export function BuiltInGlass() {
  const { values } = useSettings();
  const { data } = useSharedNullRpcQuery(companionsContract, "installedCompanions");
  return <GlassStyle values={data?.glass === false && values?.liquidGlass === true ? everySurface : undefined} />;
}
