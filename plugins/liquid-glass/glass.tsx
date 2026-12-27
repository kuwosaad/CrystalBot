import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { enabledChoices } from "./choices";
import { material } from "./material";

// Withdraw the marker as well as the CSS so photo surfaces fall back to solid.
const media = () => matchMedia("(prefers-reduced-transparency: no-preference) and (forced-colors: none)");
function subscribe(listener: () => void) {
  const query = media();
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

/** Shared by the standalone Liquid Glass plugin and CrystalBot's built-in glass. */
export function GlassStyle({ values }: { values: Record<string, unknown> | undefined }) {
  const allowed = useSyncExternalStore(subscribe, () => media().matches);
  if (!values || !allowed || !CSS.supports("backdrop-filter", "blur(1px)")) return null;
  const active = enabledChoices(values);
  const flags = active.join(" ");
  const effects = [
    !active.includes("blur") && "--hotz-blur:0px;",
    !active.includes("colour") && "--hotz-saturation:100%;",
    !active.includes("edges") && "--hotz-rim:none; --hotz-glint:0;",
  ].filter(Boolean).join(" ");
  const rules = active.map(key => {
    if (!(key in material)) return "";
    const css = material[key as keyof typeof material];
    return key === "header" ? `@supports (mask-image:linear-gradient(black,transparent)) { ${css} }` : css;
  }).join("\n");

  // A keyed replacement publishes the same choices to the photo renderer.
  // Unmount removes both the rules and the marker in one operation.
  return createPortal(<style key={flags} data-hotz-glass-v1={flags}>{`
    /* Scope by host version in CSS so either plugin can load first. */
    html:where(:has(> head > meta[name="hotz-glass-host"][content="1"])) { ${effects} ${rules} }
  `}</style>, document.head);
}
