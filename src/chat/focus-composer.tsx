import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Follow the Focus Layout shell and BB's current form. Never move, replace or
// write to the editor, including during a failed or still-pending submission.
export function FocusComposer() {
  const anchor = useRef<HTMLStyleElement>(null);
  const [region, setRegion] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = anchor.current?.closest("[data-app-composer]");
    const shell = root?.closest("[data-app-shell]");
    if (!root || !shell) return;
    const sync = () => {
      const form = shell.hasAttribute("data-fl-mode")
        ? root.querySelector("[data-follow-up-composer] form[data-promptbox]:not([data-promptbox-compact])")
        : null;
      setRegion(form?.querySelector("[data-promptbox-action-row]")
        ? form.querySelector<HTMLElement>("[data-promptbox-input-region]") : null);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(shell, { attributeFilter: ["data-fl-mode"] });
    observer.observe(root, { childList: true, subtree: true, attributeFilter: ["data-promptbox-compact"] });
    return () => observer.disconnect();
  }, []);
  return <>
    <style ref={anchor}>{region && style}</style>
    {region && createPortal(<span hidden data-focus-tools="expanded" />, region)}
  </>;
}

// Keep the native placeholder, toolbar and footer aligned in every draft state.
const style = `
[data-fl-mode] [data-app-composer]:has([data-focus-tools]) {
  & [data-composer-box], & form[data-promptbox]:has([data-focus-tools]) {
    width:100%; margin-inline:auto;
  }
  & form[data-promptbox]:has([data-focus-tools]) {
    & [data-promptbox-editor-scroll] {
      min-height:min(67px, var(--composer-editor-available-height, 67px))!important;
      font-size:max(15px, 1em);
    }
    & [data-liquid-action="mic"] { padding-inline-end:0 }
    & button[aria-label="Stop run"] { width:36px; height:36px; border-radius:50% }
    @media (max-width:767px) {
      & button:is([aria-label="Stop run"],[aria-label="Start voice input"],[aria-label="Prompt actions"]) {
        min-width:44px; min-height:44px;
      }
    }
  }
}
`;
