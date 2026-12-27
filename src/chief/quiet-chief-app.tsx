import { useEffect } from "react";
import { watchWaitingRequests } from "../chat/tool-visibility";
import { QUIET_CSS, QUIET_STYLE_ID } from "./quiet-chief-style";
import { useStyleSheet } from "../interface/ui-shared";

export function useQuietChiefStyle(active: boolean) {
  useEffect(() => active ? watchWaitingRequests() : undefined, [active]);
  useStyleSheet(QUIET_STYLE_ID, QUIET_CSS, active);
}
