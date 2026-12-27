import { useBbNavigate, type PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef } from "react";
import { CHIEF_VIEW_PATH, hasChiefTarget } from "../chat/chat-view-app";
import { useSimpleMode } from "../interface/simple-mode-app";

/** Set once per app window so the Chief only opens on launch, never after the user navigates away. */
export const CHIEF_LAUNCH_KEY =
  "hotz:chief-launch";

function launchedAlready() {
  try { return window.sessionStorage.getItem(CHIEF_LAUNCH_KEY) === "1"; } catch { return true; }
}
function markLaunched() {
  try { window.sessionStorage.setItem(CHIEF_LAUNCH_KEY, "1"); } catch { /* private mode: one redirect at most per mount */ }
}

/**
 * bb has no start-page setting and always opens on "/" (its new-thread home).
 * In Simple mode, a fresh launch on "/" opens the Chief instead. Deep links,
 * search targets and later visits to "/" are left alone.
 */
export function ChiefLaunch() {
  const navigate = useBbNavigate();
  const { loaded, mode } = useSimpleMode();
  const decided = useRef(launchedAlready());
  useEffect(() => {
    if (decided.current || !loaded) return;
    decided.current = true;
    markLaunched();
    if (mode !== "simple" || window.location.pathname !== "/" || hasChiefTarget()) return;
    navigate.toPluginPanel(CHIEF_VIEW_PATH, { replace: true });
  }, [loaded, mode, navigate]);
  return null;
}

export function registerChiefLaunch(app: PluginAppBuilder) {
  app.slots.experimental_appOverlay({ id: "chief-launch", component: ChiefLaunch });
}
