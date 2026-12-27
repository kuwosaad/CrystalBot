import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { textScaleContract } from "./text-scale-contract";
import { useStyleSheet } from "../interface/ui-shared";

export const TEXT_SCALE_STYLE_ID = "bb-running-threads-text-scale-css";

/**
 * Raises BB's readable typography by one modest step (~1px / +0.0625rem) on
 * both desktop and phone:
 * - Host Tailwind `--text-*` tokens on `html:root` (desktop + coarse mobile)
 * - `running-threads-plus` fixed-px utility classes (`text-[10px]`..`text-[15px]`,
 *   `sm:text-[13px]`) and Classic sidebar labels scoped to the plugin root
 * Leaves root `rem`, `--spacing`, icon sizes, font family, wallpaper, and glass
 * untouched, and removes cleanly when `largerText` is turned off.
 */
export const TEXT_SCALE_CSS = `
html:root {
  --text-2xs: 0.6875rem;
  --text-2xs--line-height: 0.9375rem;
  --text-xs: 0.8125rem;
  --text-xs--line-height: 1.125rem;
  --text-sm: 0.875rem;
  --text-sm--line-height: 1.25rem;
  --text-base: 1rem;
  --text-base--line-height: 1.5rem;
  --text-lg: 1.1875rem;
  --text-lg--line-height: 1.75rem;
  --text-xl: 1.3125rem;
  --text-xl--line-height: 1.75rem;
}

@media (width <= 767px) and (pointer: coarse) {
  html:root {
    --text-2xs: 0.75rem;
    --text-2xs--line-height: 1rem;
    --text-xs: 0.9375rem;
    --text-xs--line-height: 1.3125rem;
    --text-sm: 1rem;
    --text-sm--line-height: 1.5rem;
    --text-base: 1.0625rem;
    --text-base--line-height: 1.5625rem;
  }

  /* Keep the single-line collapsed Queue bar on narrow phones at baseline token
     size so the scheduled timestamp stays fully visible without ellipsis. */
  html:root [data-queued-messages-mode="collapsed"] {
    --text-2xs: 0.6875rem;
    --text-2xs--line-height: 0.9375rem;
    --text-xs: 0.875rem;
    --text-xs--line-height: 1.25rem;
  }
}

/* Scoped +1px step for running-threads-plus fixed-px surfaces (widget, Open Work,
   mentions, sidebar pills/labels, cards). Unlayered so it cleanly beats
   Tailwind v4 @layer utilities while largerText is enabled. */
html:root [data-bb-plugin="running-threads-plus"] .text-\\[10px\\],
html:root [data-bb-plugin="running-threads-plus"].text-\\[10px\\] { font-size: 11px; }
html:root [data-bb-plugin="running-threads-plus"] .text-\\[11px\\],
html:root [data-bb-plugin="running-threads-plus"].text-\\[11px\\] { font-size: 12px; }
html:root [data-bb-plugin="running-threads-plus"] .text-\\[12px\\],
html:root [data-bb-plugin="running-threads-plus"].text-\\[12px\\] { font-size: 13px; }
html:root [data-bb-plugin="running-threads-plus"] .text-\\[13px\\],
html:root [data-bb-plugin="running-threads-plus"].text-\\[13px\\] { font-size: 14px; }
html:root [data-bb-plugin="running-threads-plus"] .text-\\[13\\.5px\\],
html:root [data-bb-plugin="running-threads-plus"].text-\\[13\\.5px\\] { font-size: 14.5px; }
html:root [data-bb-plugin="running-threads-plus"] .text-\\[14px\\],
html:root [data-bb-plugin="running-threads-plus"].text-\\[14px\\] { font-size: 15px; }
/* Keep narrow sidebar bot-row names at 14px (matching the bumped 14px desktop
   chat text) so names like "Researcher" do not newly ellipsize. */
html:root [data-bb-plugin="running-threads-plus"] [data-simple-roster] li[data-agent] .text-\\[14px\\] { font-size: 14px; }
html:root [data-bb-plugin="running-threads-plus"] .text-\\[15px\\],
html:root [data-bb-plugin="running-threads-plus"].text-\\[15px\\] { font-size: 16px; }

@media (width >= 40rem) {
  html:root [data-bb-plugin="running-threads-plus"] .sm\\:text-\\[13px\\],
  html:root [data-bb-plugin="running-threads-plus"].sm\\:text-\\[13px\\] { font-size: 14px; }
}

html:root [data-classic-sidebar] [data-agent="Chief"] > div > a > span:last-child { font-size: 15px; }
html:root [data-classic-sidebar] [data-bots-label] { font-size: 13px; }
/* Phone rows share one size at every width. Long names wrap beside the controls. */
@media (max-width: 767px) {
  html:root [data-classic-sidebar] [data-simple-roster] :is([data-agent="Chief"], li[data-agent]) > div > a > span.flex-1,
  html:root [data-classic-sidebar] :is([data-bots-label], [data-other-threads] > div > button) { font-size: 14px; }
}
html:root [data-chief-busy] { font-size: 14px; }
`;

/**
 * App-wide invisible bridge mounted in `experimental_appOverlay`.
 * Injects the modest typography step only while `largerText` is enabled.
 */
export function TextScaleBridge() {
  const query = useSharedNullRpcQuery(textScaleContract, "getTextScale");
  useStyleSheet(TEXT_SCALE_STYLE_ID, TEXT_SCALE_CSS, query.data?.larger === true);
  return null;
}
