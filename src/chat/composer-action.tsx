import { useComposer } from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useRef } from "react";

const group = "[data-promptbox-submit-group]";
const mic = 'button[type="button"][aria-label="Start voice input"]:enabled';
const submit = 'button[data-promptbox-submit-action][type="submit"][aria-busy="false"]';

// The SDK owns draft readiness. Only opt into the two native layouts we know.
// In particular, BB reuses the submit slot for Stop, and replaces the idle mic
// entirely during recording and transcription.
function actionRow(root: Element, empty: boolean) {
  const groups = Array.from(root.querySelectorAll(`form[data-promptbox] [data-promptbox-standard-actions] > ${group}`))
    .filter(el => el.closest("[data-app-composer]") === root && !el.closest("[data-queued-message-inline-editor]"));
  if (groups.length !== 1) return;
  const slot = groups[0]!;
  const row = slot.parentElement!;
  const voice = slot.previousElementSibling;
  const send = slot.querySelector<HTMLButtonElement>(submit);
  if (!voice?.matches("span") || !voice.querySelector(`:scope > ${mic}:only-child > svg[data-icon="Mic"]`)) return;
  if (!send?.querySelector(':scope > svg[data-icon="CornerDownLeft"]:only-child')) return;
  if (send.matches(":disabled") !== empty || slot.querySelectorAll("[data-promptbox-submit-action]").length !== 1) return;
  const label = send.ariaLabel ?? "";
  if (empty) {
    if (label !== "Submit (Enter)" && label !== "Enter a prompt or attach a file.") return;
  } else if (!/^(Submit|Steer current run|Steer when ready|Queue follow-up|Queue for after the stop) \(Enter\)(, |$)/.test(label)) return;

  const menu = slot.querySelector(":scope > [data-promptbox-send-menu]:only-child");
  if (menu) {
    const options = menu.querySelector(':scope > button[aria-label="Send options"]:last-child');
    if (!options || menu.children.length !== 2) return;
    const wrapped = menu.querySelector(":scope > [data-promptbox-submit-disabled-reason] > button:only-child");
    if (menu.firstElementChild !== send && wrapped !== send) return;
    if (empty && !options.matches(':disabled[aria-hidden="true"]')) return;
  } else if (!send.matches(`${group} > span:only-child > button:only-child`)) return;
  const visible = empty ? voice.firstElementChild : send;
  if (!visible || visible.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"]') ||
      visible.checkVisibility?.({ visibilityProperty: true }) === false) return;
  return row;
}

export function ComposerAction() {
  const { isEmpty, isSubmittingBlocked } = useComposer();
  const anchor = useRef<HTMLStyleElement>(null);
  useLayoutEffect(() => {
    const root = anchor.current?.closest("[data-app-composer]");
    // Leave loading, uploading and other blocked nonempty drafts to BB.
    if (!root || isEmpty !== isSubmittingBlocked) return;
    let current: HTMLElement | undefined;
    const sync = () => {
      const next = actionRow(root, isEmpty);
      if (next === current) return;
      current?.removeAttribute("data-liquid-action");
      current = next;
      if (current) current.dataset.liquidAction = isEmpty ? "mic" : "send";
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: [
        "aria-label", "aria-hidden", "aria-disabled", "aria-busy", "disabled", "hidden", "inert", "type", "data-icon",
        "class", "style", "data-promptbox", "data-promptbox-submit-disabled-reason",
        "data-promptbox-submit-action", "data-promptbox-submit-group", "data-promptbox-standard-actions", "data-promptbox-send-menu",
      ],
    });
    return () => {
      observer.disconnect();
      current?.removeAttribute("data-liquid-action");
    };
  }, [isEmpty, isSubmittingBlocked]);
  return <style ref={anchor}>{style}</style>;
}

const style = `
[data-liquid-action="mic"] > ${group}:has(${submit}:disabled),
[data-liquid-action="send"] > span:has(+ ${group}) { display:none !important }
/* Reserve BB's desktop options chevron even when disabled. */
[data-liquid-action="mic"]:has(> ${group} > [data-promptbox-send-menu]) { padding-inline-end:1.5rem }
[data-liquid-action="send"] [data-promptbox-send-menu] {
  background:transparent !important; color:var(--foreground) !important; margin:0; transition:none;
}
[data-liquid-action="send"] button[aria-label="Send options"] { transition:none }
[data-liquid-action="send"] ${group} button[data-promptbox-submit-action][type="submit"]:enabled {
  margin:0; padding:0; width:32px; height:32px; border-radius:50% !important;
  /* The host forces transparent background-color inside its split button. */
  box-shadow:inset 0 0 0 24px var(--color-white, white);
  border:1px solid color-mix(in srgb, var(--color-zinc-950, black) 55%, transparent);
  transition:none;
}
[data-liquid-action="send"] ${submit} > svg { display:none }
[data-liquid-action="send"] ${submit}::after {
  content:""; width:20px; height:20px; background:var(--color-zinc-950, black);
  clip-path:polygon(50% 5%, 91% 46%, 83% 54%, 56% 27%, 56% 95%, 44% 95%, 44% 27%, 17% 54%, 9% 46%);
}
[data-liquid-action] :is(${mic},${submit}):focus-visible { outline:2px solid var(--foreground); outline-offset:2px }
@media (forced-colors:active) {
  [data-liquid-action="send"] ${submit}::after { background:ButtonText; forced-color-adjust:none }
}
@media (max-width:767px) {
  [data-liquid-action="send"] ${group} button[data-promptbox-submit-action][type="submit"]:enabled,
  [data-liquid-action="mic"] ${mic},
  [data-promptbox-standard-actions] > ${group} > span > ${mic}[data-promptbox-submit-action]:has(> svg[data-icon="Mic"]) {
    width:44px; height:44px; border-radius:50%;
  }
}
`;
