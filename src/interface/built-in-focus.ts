import { useEffect } from "react";
import { mountFocus } from "../../plugins/focus-layout/focus";
import { companionsContract } from "./companions";
import { useSharedNullRpcQuery } from "./shared-rpc-query";

export function BuiltInFocus() {
  const { data } = useSharedNullRpcQuery(companionsContract, "installedCompanions");
  useEffect(() => {
    // Respect standalone installs, including deliberately disabled ones.
    if (data?.focus !== false || document.getElementById("focus-layout")) return;
    const controller = new AbortController();
    const dispose = mountFocus({ signal: controller.signal });
    return () => {
      controller.abort();
      dispose();
    };
  }, [data?.focus]);
  return null;
}
