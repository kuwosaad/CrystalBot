import { glassEnabled } from "./glass-contract";
// The selector is also used by the frosted fallback. Leave live work floating,
// and never refract a card's children a second time.
const activity = ':is([data-timeline-row-list="top-level"] > [data-timeline-items], [data-timeline-row-list="top-level"]) > [data-timeline-row-id]';
export const bubble = '[data-timeline-row-id*=":assistant:"] > [data-message-column] > [data-sidebar-swipe-selectable]';
export const userBubble = '[data-timeline-row-id*=":user-seed:"] > [data-message-column] [class~="group/message"] > div > div:first-child';
export const activityCard = activity + ':not([data-timeline-row-id*=":op:reasoning:"]) > div.rounded-md:not(:has(> [class~="group/timeline-row"] [data-motion=shine]))';
const messages = `:is(${bubble}, ${userBubble}, ${activityCard}, ${bubble} [data-result-card])`;
export const composer = "[data-app-composer] form[data-promptbox]";
export const sample = "[data-wallpaper-sample]";
export const glassSurfaces = `:is([data-chat-wallpaper="chat"] :is([data-thread-window] :is(${messages}, ${composer}), [data-role-chat-page] ${composer}), [data-wallpaper-preview] ${sample})`;

// Use a solid cover while settings load, when the companion is absent,
// or when the user has turned off this surface. Keep the same box metrics.
function surface(key: string, selector: string, cover = "--wallpaper-surface") {
  // Use the same surface list for opt-in tint and solid fallback.
  const tint = key === "results" || key === "sheet" ? "" :
    `html${glassEnabled(key)} ${selector} { background-image:${tintLayer}!important; }`;
  return `${tint}
  html:not(${glassEnabled(key)}) ${selector} {
    background:rgb(from var(${cover},var(--background)) r g b / 1)!important;
    backdrop-filter:none!important;
    -webkit-backdrop-filter:none!important;
    box-shadow:none!important;
  }`;
}

const chat = '[data-chat-wallpaper="chat"] [data-thread-window]';
/* BB's document layout, used by Chief, has a sticky footer without data-scroll-footer.
   :where keeps both forms at one attribute's specificity, so other chats keep their cascade. */
export const chatFooter = ":is([data-scroll-footer], :where(.chief-document-chat > [data-thread-window]) > .sticky)";
const phone = "(pointer:coarse) and (width < 768px)";
const tintLayer = "linear-gradient(var(--hotz-glass-tint,transparent),var(--hotz-glass-tint,transparent))";

export const wallpaperStyle = `
:is([data-bot-settings] > [data-wallpaper-open], [data-crystalbot-settings] [data-wallpaper-open]) {
  display:flex; align-items:center; gap:14px; width:100%; min-height:54px; font-size:16px;
  padding:10px 8px; border:0; border-radius:0; background:transparent; color:inherit; text-align:left; cursor:pointer;
  & img { width:42px; height:32px; object-fit:cover; border-radius:8px; margin-left:auto }
}
/* Focus reserves 72px plus the safe area outside the clipped chat viewport. */
@media ${phone} and (forced-colors:none) {
  [data-fl-mode]:has([data-chat-wallpaper="chat"] [data-app-composer]) > [data-wallpaper-art]::after {
    content:""; position:absolute; inset:auto 0 0; height:calc(72px + env(safe-area-inset-bottom));
    background:rgb(from var(--wallpaper-surface-strong) r g b / 1);
  }
  /* With no dock, the running-bots tab has a slimmer strip there. Paint that instead. */
  body:has([data-running-widget-root]) [data-app-shell]:not([data-fl-mode]):has([data-chat-wallpaper="chat"] [data-app-composer]) > [data-wallpaper-art]::after {
    content:""; position:absolute; inset:auto 0 0; height:calc(56px + env(safe-area-inset-bottom));
    background:rgb(from var(--wallpaper-surface-strong) r g b / 1);
  }
}
[data-wallpaper-art] { position:fixed; inset:0; pointer-events:none; z-index:-1 }
[data-app-shell]:has(> [data-wallpaper-art]) {
  isolation:isolate;
  & [data-sidebar="inset"]::before, & [data-sidebar="inset"], & [data-sidebar="sidebar"], & [data-sidebar="content"],
  & [data-sidebar="collapsible-body"] { background:transparent!important }
  & [data-sidebar="panel"] {
    background:var(--sidebar)!important;
    --muted-foreground:color-mix(in srgb,var(--sidebar-foreground) 90%,var(--sidebar));
    --subtle-foreground:var(--muted-foreground);
    @supports (backdrop-filter:blur(1px)) {
      @media (prefers-reduced-transparency:no-preference) and (not (${phone})) and (forced-colors:none) {
        background:color-mix(in srgb,var(--sidebar) 68%,transparent)!important;
        backdrop-filter:blur(var(--hotz-blur,24px)) saturate(var(--hotz-saturation,130%));
        &:is(html${glassEnabled("drawer")} *) { background-image:${tintLayer}!important; }
      }
    }
  }
  /* Smoke the stationary drawer, not its controls. Keep frost under the lens
     on first paint, on settings pages and when graphics are unavailable. */
  @supports (backdrop-filter:blur(1px)) {
    @media (prefers-reduced-transparency:no-preference) and (not (${phone})) and (forced-colors:none) {
      &:is(html.dark${glassEnabled("drawer")}${glassEnabled("sidebar")} *) [data-sidebar="panel"]:has([data-classic-sidebar]) {
        text-shadow:var(--hotz-clear-shadow,none);
        background:var(--hotz-clear-base,color-mix(in srgb,color-mix(in srgb,var(--sidebar) 28%,black) 60%,transparent))!important;
        background-image:${tintLayer}!important;
        backdrop-filter:blur(var(--hotz-blur,5px)) saturate(var(--hotz-saturation,125%)) var(--hotz-clear-filter,brightness(.77));
        & [data-classic-sidebar] {
          background:linear-gradient(130deg,#ffffff08,transparent 25%,transparent 80%,#bddaff05);
          &::before { opacity:var(--hotz-glint,.62) }
        }
        &:has(> [data-wallpaper-lenses]) [data-classic-sidebar] {
          background-image:${tintLayer},linear-gradient(130deg,#ffffff08,transparent 25%,transparent 80%,#bddaff05);
        }
        & > [data-wallpaper-lenses] { filter:var(--hotz-clear-filter,brightness(.72)) }
      }
    }
  }
  /* BB keeps the mobile drawer stationary under the moving chat. Reveal only its exposed edge. */
  & [data-sidebar="panel"][data-sidebar-state] {
    clip-path:inset(0 0 0 0);
    @media (prefers-reduced-motion:no-preference) { transition:clip-path 220ms cubic-bezier(.32,.72,0,1) }
    &[data-state="closed"] { clip-path:inset(0 100% 0 0) }
  }
  &:is(html${glassEnabled("sidebar")} *) [data-classic-sidebar] {
    background:linear-gradient(135deg,#ffffff0a,transparent 70%);
    box-shadow:var(--hotz-rim,inset 0 0 0 1px var(--sidebar-border),0 4px 12px #0001);
  }
  & [data-split-pane-id]:not([data-chat-wallpaper]):not(:has([data-chat-wallpaper])) { background-color:var(--background) }
  /* The framed inset mask is a backdrop root. Paint inside it too, in the
     same viewport coordinates, so bubbles can sample wallpaper rather than air. */
  &[data-wallpaper-shared] [data-chat-wallpaper] { background-image:none!important }
  /* Narrow layouts translate the inset for the drawer, rebasing fixed backgrounds.
     Their unmasked chat can sample the stationary shell art directly. */
  @media (min-width:768px) and (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
    /* Keep the fixed photo painted inside the framed inset through the fold too,
       since the inset itself is no longer transformed. */
    &[data-framed][data-wallpaper-shared] [data-chat-wallpaper] {
      background-image:var(--wallpaper-image)!important;
      background-attachment:fixed,fixed;
    }
  }
  /* Keep the first mount behind the drawer even when split panes paint locally. */
  & > [data-wallpaper-art] ~ [data-wallpaper-art] { display:none }
  @media (prefers-reduced-transparency:reduce), (forced-colors:active) {
    & [data-sidebar="panel"] { background:var(--sidebar)!important; backdrop-filter:none }
  }
}
/* Running lives outside the pane. Keep the widget's native opaque phone
   and accessibility fallbacks, and its existing theme when there is no photo. */
@supports (backdrop-filter:blur(1px)) {
  @media (prefers-reduced-transparency:no-preference) and (not (${phone})) and (forced-colors:none) {
    html${glassEnabled("sidebar")} body:has([data-app-shell] > [data-wallpaper-art]) [data-running-widget-panel] {
      background-color:var(--hotz-clear-base,color-mix(in srgb,var(--background) 78%,transparent));
      &, & button { text-shadow:var(--hotz-clear-shadow-light,none) }
    }
    html.dark${glassEnabled("sidebar")} body:has([data-app-shell] > [data-wallpaper-art]) [data-running-widget-panel] {
      background-color:var(--hotz-clear-base,color-mix(in srgb,color-mix(in srgb,var(--sidebar) 30%,black) 68%,transparent));
      &, & button { text-shadow:var(--hotz-clear-shadow,none) }
    }
  }
}
/* Focus mounts the rail and its thread list outside the shell. Both use
   light ink. Keep the native controls, hover bridge and fold geometry intact. */
body:has([data-app-shell] > [data-wallpaper-art]) #focus-layout > :is(nav, #focus-bot-threads) {
  background:color-mix(in srgb,var(--sidebar) 6%,black);
  backdrop-filter:none;
  box-shadow:none;
  @supports (backdrop-filter:blur(1px)) {
    @media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
      &:is(html${glassEnabled("drawer")}${glassEnabled("sidebar")} *) {
        &, & button { text-shadow:var(--hotz-clear-shadow,none) }
        & button svg { filter:var(--hotz-clear-icon,none) }
        background:var(--hotz-clear-base,color-mix(in srgb,black 62%,transparent));
        backdrop-filter:blur(var(--hotz-blur,5px)) saturate(var(--hotz-saturation,125%)) var(--hotz-clear-filter,);
        box-shadow:var(--hotz-rim,inset 0 1px 1px #ffffff65,inset 0 -1px 1px #bedfff38,0 8px 22px #0003);
        &:not(:has(> [data-wallpaper-lenses])) { background-image:${tintLayer} }
        &:has(> [data-wallpaper-lenses])::after {
          content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
          z-index:-1; background:var(--hotz-glass-tint,transparent);
        }
        & > [data-wallpaper-lenses] { filter:var(--hotz-clear-filter,brightness(.72)) }
      }
    }
  }
  @media (forced-colors:active) { background:Canvas; color:CanvasText; outline:1px solid CanvasText }
}
/* On phones the running-bots tab and Latest sit near the dock, so they take its dark surface, solid. */
@media ${phone} {
  body:has([data-app-shell] > [data-wallpaper-art]) {
    --phone-float:color-mix(in srgb,var(--sidebar) 6%,black); --phone-float-ink:#f5f9ff; --phone-float-edge:#ffffff3d;
  }
}
[data-wallpaper-art], [data-chat-wallpaper] {
  background-position:center top,center top; background-size:cover,cover; background-repeat:no-repeat,no-repeat;
  --wallpaper-glass:inset 0 1px 1px #ffffff52,inset 0 -1px 1px #bedfff26,0 4px 18px #0002;
}
html [data-chat-wallpaper="settings"] {
  & > div, & [data-agent-peek] > div { min-height:100% }
  & header:has([data-testid="app-page-header-content-row"]) {
    background:transparent!important;
    border-bottom-color:transparent!important;
    color:var(--wallpaper-text);
    --foreground:var(--wallpaper-text);
    --muted-foreground:var(--wallpaper-text-muted);
  }
  & [data-settings-jumps] {
    --foreground:var(--wallpaper-text);
    --background:rgb(from var(--wallpaper-surface-strong) r g b / 1);
    --accent:color-mix(in srgb,var(--wallpaper-text) 8%,var(--background));
    --border:var(--wallpaper-border);
  }
  @media not all and ${phone} {
    &[data-role-chat-page]:is(html${glassEnabled("newChat")} *) > div {
      backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-blur)));
    }
  }
  & [data-peek-hero], & [data-peek-back], & [data-peek-section] {
    background:var(--wallpaper-surface); border-radius:20px;
    --muted-foreground:var(--wallpaper-text-muted);
  }
  & :is([data-peek-hero],[data-peek-back]) {
    color:var(--wallpaper-text);
    --foreground:var(--wallpaper-text);
    --background:var(--wallpaper-accent-text);
    --accent:color-mix(in srgb,var(--wallpaper-text) 8%,var(--background));
  }
  & [data-bot-look] {
    color:var(--wallpaper-text);
    --foreground:var(--wallpaper-text);
    --muted-foreground:var(--wallpaper-text-muted);
    --background:var(--wallpaper-surface-strong);
    --border:var(--wallpaper-border);
    --accent:color-mix(in srgb,var(--wallpaper-text) 14%,transparent);
  }
  & [data-bot-settings], & [data-hotz-history] {
    background:var(--wallpaper-surface-strong)!important; box-shadow:var(--hotz-rim,var(--wallpaper-glass));
    border:1px solid var(--wallpaper-border);
    color:var(--wallpaper-text);
    --foreground:var(--wallpaper-text);
    --muted-foreground:var(--wallpaper-text-muted);
    --subtle-foreground:var(--wallpaper-text-muted);
    --background:rgb(from var(--wallpaper-surface-strong) r g b / 1);
    --border:var(--wallpaper-border);
    --accent:color-mix(in srgb,var(--wallpaper-text) 8%,var(--background));
    & [data-main-chat-badge] { --accent:color-mix(in srgb,var(--wallpaper-text) 4%,transparent) }
  }
  @supports (backdrop-filter:blur(1px)) {
    @media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
      &[data-wallpaper-ink="light"] { --panel-frost:brightness(3.1) brightness(.322) }
      &[data-wallpaper-ink="dark"] { --panel-frost:invert(1) brightness(4) brightness(.25) invert(1) }
      &[data-wallpaper-boxes="glass"] { --panel-guard-opacity:.76 }
      &:is(html${glassEnabled("history")} *) [data-hotz-history] {
        & :is(button,summary):hover {
          background:transparent!important;
          outline:2px solid color-mix(in srgb,var(--wallpaper-text) 55%,transparent)!important;
          outline-offset:-2px;
        }
        & [data-peek-section="current"] > button:hover { background:var(--background)!important }
      }
      &:is(html${glassEnabled("profile")} *) :is([data-peek-hero],[data-peek-back]) {
        backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-blur))) var(--wallpaper-frost-filter,);
        background-color:var(--wallpaper-glass-base,var(--wallpaper-surface));
        --muted-foreground:var(--wallpaper-glass-muted,var(--wallpaper-text-muted));
      }
      &:is([data-wallpaper-ink="light"],[data-wallpaper-ink="dark"]):is(html${glassEnabled("profile")} *) [data-bot-settings],
      &:is([data-wallpaper-ink="light"],[data-wallpaper-ink="dark"]):is(html${glassEnabled("history")} *) [data-hotz-history] {
        background-color:var(--wallpaper-surface)!important;
        position:relative; z-index:0; backdrop-filter:none!important;
        --muted-foreground:var(--wallpaper-text); --subtle-foreground:var(--wallpaper-text);
        &::before, &::after {
          content:""; position:absolute; inset:0; pointer-events:none; border-radius:inherit;
          z-index:-2; backdrop-filter:blur(var(--hotz-blur,14px));
        }
        &::after { z-index:-1; backdrop-filter:var(--panel-frost); opacity:var(--panel-guard-opacity,.86) }
      }
    }
  }
}
html [data-chat-wallpaper="chat"] {
  & [data-thread-window], & [data-app-composer],
  & [data-thread-window] [data-page-scroll-viewport], & [data-thread-window] ${chatFooter} > .bg-background {
    background:transparent!important;
  }
  /* BB paints this scroll cue below the clear header, inside the thread. */
  & [data-thread-window] [data-testid="title-bar-scroll-fade"] { display:none }
  & header:has([data-classic-glass-header]),
  &:has([data-role-chat-page]) header:has([data-testid="app-page-header-content-row"]) {
    background:transparent!important;
    border-bottom-color:transparent!important;
    color:var(--wallpaper-text);
    --foreground:var(--wallpaper-text);
    --muted-foreground:var(--wallpaper-text-muted);
  }
  & [data-classic-glass-pill], & [data-thread-window] [data-app-composer] form[data-promptbox],
  & [data-role-chat-page] [data-app-composer] form[data-promptbox],
  & [data-thread-window] [data-timeline-row-id*=":assistant:"] > [data-message-column] > [data-sidebar-swipe-selectable],
  & [data-thread-window] [data-timeline-row-id*=":user-seed:"] > [data-message-column] [class~="group/message"] > div > div:first-child {
    background:var(--wallpaper-surface)!important;
    border-color:var(--wallpaper-border)!important;
    @media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
      backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-blur))) saturate(var(--hotz-saturation,120%));
    }
    box-shadow:var(--hotz-rim,var(--wallpaper-glass));
    color:var(--wallpaper-text);
    --muted-foreground:var(--wallpaper-text-muted);
  }
  /* Custom bot colours can oppose the photo even when the app theme matches. */
  & [data-classic-glass-pill] [data-bot-pill-name] {
    color:var(--wallpaper-text)!important;
  }
  @supports (backdrop-filter:blur(1px)) {
    @media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
      & [data-classic-glass-pill]:is([data-bot-header-center],[data-bot-header-pill]) {
        backdrop-filter:blur(var(--hotz-blur,12px)) var(--wallpaper-frost-filter)!important;
        text-shadow:var(--wallpaper-ink-shadow,none);
        background-color:var(--wallpaper-glass-base)!important;
      }
    }
  }
  /* Repaint only in the wide framed layout, where fixed coordinates hold.
     Mobile, web and split wallpapers keep the solid text-shielding footer. */
  --footer-solid:rgb(from var(--wallpaper-surface-strong) r g b / 1);
  & ${chatFooter} { background:var(--footer-solid) }
  & ${chatFooter} [data-overflow-fade="above"] { height:40px; top:-40px; background:linear-gradient(transparent,var(--footer-solid)) }
  &:is(html${glassEnabled("composer")} *) ${chatFooter} {
    --footer-solid:rgb(from var(--wallpaper-surface-strong) r g b / 1);
    background:var(--footer-solid);
    /* Elsewhere let the wallpaper show through as a blurred tint. Solid stays when transparency is off. */
    @supports (backdrop-filter:blur(1px)) {
      @media (prefers-reduced-transparency:no-preference) and (not (${phone})) and (forced-colors:none) {
        --footer-solid:rgb(from var(--wallpaper-surface-strong) r g b / .55);
        /* Keep the footer shield out of the composer's backdrop chain. */
        background:none;
        &::before {
          content:""; position:absolute; inset:0; z-index:-1; pointer-events:none;
          background:var(--footer-solid); backdrop-filter:blur(var(--hotz-blur,24px)) saturate(var(--hotz-saturation,120%));
        }
      }
    }
    @supports (backdrop-filter:blur(1px)) {
      @media (min-width:768px) and (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
        &:is([data-wallpaper-shared] *) {
          &::before { display:none }
          &, & [data-overflow-fade="above"] {
            background-color:transparent;
            background-image:var(--wallpaper-image);
            background-position:center top,center top;
            background-size:cover,cover;
            background-repeat:no-repeat,no-repeat;
            background-attachment:fixed,fixed;
          }
          & [data-overflow-fade="above"] { mask-image:linear-gradient(transparent,black) }
        }
      }
    }
  }
  & ${chatFooter} button:not(form *) {
    background:var(--wallpaper-surface); color:var(--wallpaper-text-muted);
    border-radius:999px; box-shadow:0 0 0 3px var(--wallpaper-surface);
  }
  & ${chatFooter} button[aria-label="Scroll to latest event"] {
    background:var(--wallpaper-surface-strong); border-color:var(--wallpaper-border);
    color:var(--wallpaper-text); box-shadow:var(--hotz-rim,var(--wallpaper-glass));
    &:hover { background:color-mix(in srgb,var(--wallpaper-text) 14%,var(--wallpaper-surface-strong)) }
  }
  /* Every native activity row in the main list (turn summaries, commands,
     compaction notes, messages from other chats) sits on the same glass as
     the bubbles instead of bare wallpaper. Nested rows inherit their card. */
  & :is([data-timeline-row-list="top-level"] > [data-timeline-items], [data-timeline-row-list="top-level"]) > [data-timeline-row-id] > div.rounded-md {
    width:fit-content; max-width:min(calc(100% - 16px),620px); margin-inline:8px; opacity:1;
    border-radius:12px; border:1px solid var(--wallpaper-border);
    background:var(--wallpaper-surface); box-shadow:var(--hotz-rim,var(--wallpaper-glass)); color:var(--wallpaper-text);
    --muted-foreground:var(--wallpaper-text-muted); --subtle-foreground:var(--wallpaper-text-muted);
    @media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
      backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-blur))) saturate(var(--hotz-saturation,120%));
    }
    & [class~="opacity-40"] { opacity:1 }
    &:has(button[aria-expanded=true]) { width:calc(100% - 16px); max-width:none }
  }
  /* A message from another chat is a card the width of a reply bubble. */
  & [data-timeline-row-id*=":user-seed:"] > div.rounded-md:has([data-prompt-mention]) { width:calc(100% - 16px) }
  & [data-message-column] [class~="group/message"] > .mb-1 > span,
  & [data-chief-divider] > span:not(:empty),
  & [data-chief-history-stack] > div > button {
    background:var(--wallpaper-surface); color:var(--wallpaper-text-muted);
    border-radius:999px; padding:2px 8px; box-shadow:var(--hotz-rim,var(--wallpaper-glass));
  }
  & [data-chief-history-stack] > div > button:hover { background:color-mix(in srgb,var(--wallpaper-text) 14%,var(--wallpaper-surface)); color:var(--wallpaper-text) }
  & [data-earlier-chief-chat] .bg-background { background:transparent; padding-inline:0 }
  & [data-message-column]:is(:hover,:focus-within) > .relative:has(button) > div,
  & [data-message-column] > .relative > [data-menu-open] {
    background:var(--wallpaper-surface); color:var(--wallpaper-text); border-radius:12px;
    box-shadow:0 0 0 4px var(--wallpaper-surface);
  }
  & [data-scroll-attached] > .flex-1:has([data-timeline-row-list="top-level"]) { justify-content:flex-end }
  & [data-app-composer] button[data-promptbox-submit-action][type="submit"]:enabled {
    background:var(--wallpaper-accent); color:var(--wallpaper-accent-text);
  }
  & [data-markdown-preview] strong:not(pre *,code *,[role="alert"] *) { color:var(--wallpaper-accent) }
  /* Thinking, and whatever the bot is doing right now, floats on the wallpaper
     with no card. Live thinking shows only its newest lines and fades older ones
     out at the top, so it never grows. Finished work folds back into its card. */
  /* Without backdrop-filter the app forces Solid, so cards stay solid too. */
  @supports (backdrop-filter:blur(1px)) {
    @media (prefers-reduced-transparency:no-preference) and (forced-colors:none) and (not (${phone})) {
      & [data-timeline-row-id*=":op:reasoning:"] > div,
      & :is([data-timeline-row-list="top-level"] > [data-timeline-items], [data-timeline-row-list="top-level"]) > [data-timeline-row-id] > div.rounded-md:has(> [class~="group/timeline-row"] [data-motion=shine]) {
        background:var(--wallpaper-float-backdrop)!important; border-color:transparent!important; box-shadow:none!important;
        backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-float-blur)))!important; text-shadow:var(--wallpaper-float-shadow);
        color:var(--wallpaper-float-text); --foreground:var(--wallpaper-float-text);
        --muted-foreground:var(--wallpaper-float-muted); --subtle-foreground:var(--wallpaper-float-muted);
      }
    }
  }
  & [data-timeline-row-id*=":op:reasoning:"]:has([data-motion=shine]) > div > .grid > .overflow-hidden > div {
    display:flex; flex-direction:column; justify-content:flex-end; max-height:calc(5lh + 8px); overflow:hidden;
    -webkit-mask-image:linear-gradient(#0003,#000 1.5lh); mask-image:linear-gradient(#0003,#000 1.5lh);
    & > * { flex:none }
  }
  /* The finished answer eases in instead of popping. backwards, not both, so no transform lingers and breaks its backdrop blur. */
  @media (prefers-reduced-motion:no-preference) {
    & [data-timeline-row-list="top-level"] [data-timeline-row-id*=":assistant:"]:last-child > [data-message-column] {
      animation:wallpaper-answer-in 280ms cubic-bezier(.2,.8,.2,1) backwards;
    }
  }
  /* Glass and Clear let the photo show through, so text gets a soft shadow. */
  &:is([data-wallpaper-boxes="glass"],[data-wallpaper-boxes="clear"]) [data-thread-window] :is(
    [data-timeline-row-id*=":assistant:"] > [data-message-column],
    [data-timeline-row-id*=":user-seed:"] > [data-message-column],
    [data-timeline-row-list="top-level"] [data-timeline-row-id] > div.rounded-md
  ) { text-shadow:var(--wallpaper-text-shadow); & :is(pre,code,button,input,textarea) { text-shadow:none } }
  /* Keep the header pill legible even when the box tint is zero. */
  &[data-wallpaper-boxes="clear"] {
    & [data-thread-window] [data-timeline-row-id*=":assistant:"] > [data-message-column] > [data-sidebar-swipe-selectable],
    & [data-thread-window] [data-timeline-row-id*=":user-seed:"] > [data-message-column] [class~="group/message"] > div > div:first-child,
    & :is([data-timeline-row-list="top-level"] > [data-timeline-items], [data-timeline-row-list="top-level"]) > [data-timeline-row-id] > div.rounded-md {
      /* Native prose reads --foreground, which follows the theme, not the photo. */
      --foreground:var(--wallpaper-text); --subtle-foreground:var(--wallpaper-text-muted);
    }
    /* Let the guarded header override this fallback when frost is available. */
    & :where([data-classic-glass-pill]) {
      background:var(--wallpaper-surface-strong)!important;
    }
    & [data-thread-window] [data-follow-up-composer] {
      color:var(--wallpaper-text); --foreground:var(--wallpaper-text); --muted-foreground:var(--wallpaper-text-muted);
    }
  }
}
/* Material changes the optics only. These specific covers apply in every tier. */
html [data-chat-wallpaper="chat"] [data-thread-window] ${userBubble} {
  background:var(--wallpaper-surface-user)!important;
}
html [data-chat-wallpaper="chat"] ${activityCard}:has(button[aria-expanded=true]),
html [data-chat-wallpaper="chat"][data-wallpaper-boxes="clear"] :is([data-thread-window], [data-role-chat-page]) [data-app-composer] form[data-promptbox] {
  background:var(--wallpaper-surface-strong)!important;
}
/* Inverse buttons need both colours from the same palette when the photo
   and app theme have opposite tones. Leave secondary controls alone. */
@media (forced-colors:none) {
  ${glassSurfaces} button.bg-foreground.text-background {
    --foreground:var(--wallpaper-text);
    --background:var(--wallpaper-accent-text);
  }
}
/* Bitmap layers have no layout or input of their own. The editor stacks its
   lens above the photo and shade but beneath the sample text. */
:is([data-chat-wallpaper="chat"], [data-composer-box]):has(> [data-wallpaper-lenses]) {
  isolation:isolate;
}
[data-wallpaper-lenses] {
  position:absolute; top:0; left:0; z-index:-1; pointer-events:none;
}
[data-wallpaper-preview] > [data-wallpaper-lenses] { z-index:0 }
@supports (backdrop-filter:blur(1px)) {
  @media not (prefers-reduced-transparency:reduce) {
    @media (forced-colors:none) {
      ${glassSurfaces} {
        /* Only these surfaces have a protected backdrop. The solid layer
           below still forces full alpha for disabled surfaces. */
        &:is([data-chat-wallpaper][data-wallpaper-ink] *, [data-wallpaper-preview][data-wallpaper-has-photo] *) {
          text-shadow:var(--wallpaper-ink-shadow,var(--wallpaper-text-shadow));
          --wallpaper-surface:var(--wallpaper-glass-base);
          --wallpaper-surface-user:var(--wallpaper-glass-user);
          --wallpaper-surface-strong:var(--wallpaper-glass-strong);
          --wallpaper-text-muted:var(--wallpaper-glass-muted);
          --wallpaper-accent:var(--wallpaper-glass-accent);
        }
        --foreground:var(--wallpaper-text);
        --muted-foreground:var(--wallpaper-text-muted);
        --subtle-foreground:var(--wallpaper-text-muted);
        border-radius:22px!important; border-color:transparent!important;
        box-shadow:var(--hotz-rim,inset 0 1px 1px #ffffff80,inset 0 -1px 1px #bedfff52,0 6px 18px -5px #01061766)!important;
        backdrop-filter:blur(var(--hotz-blur,9px)) var(--wallpaper-frost-filter)!important;
        &:is([data-sidebar-swipe-selectable], [class~="group/message"] > div > div:first-child) {
          padding:14px 18px;
        }
        &.rounded-md { border-radius:16px!important }
        /* Result cards are embedded in a reply. One tint covers both. */
        &[data-result-card] {
          backdrop-filter:none!important;
          background:transparent!important;
        }
        &[data-promptbox] {
          border-radius:28px!important;
          & [data-promptbox-editor-content] .is-editor-empty:first-child::before {
            color:var(--wallpaper-text-muted); opacity:1;
          }
          & button:is([data-promptbox-submit-action],[aria-label*="voice" i]) { border-radius:999px }
        }
        &:not(form):is([data-wallpaper-optical] *),
        &:is([data-wallpaper-optical] [data-composer-box]:has(> [data-wallpaper-lenses]) *) {
          backdrop-filter:none!important;
          box-shadow:var(--hotz-rim,0 10px 24px -7px #01061770,0 2px 6px #0003)!important;
        }
      }
    }
  }
}
@media (prefers-reduced-transparency:reduce), (forced-colors:active) {
  [data-wallpaper-lenses] { display:none }
  ${glassSurfaces} { backdrop-filter:none!important }
  ${glassSurfaces}[data-wallpaper-sample] { background:rgb(from var(--wallpaper-surface) r g b / 1)!important }
}
@layer hotzSolid {
@media (forced-colors:none) {
  /* Override both native frost and the companion's important glass rules.
     Keep the palette's ink and hue even when its tint is fully transparent. */
  @media ${phone} {
    [data-chat-wallpaper="chat"] :is(${bubble}, ${userBubble}, ${activity} > div.rounded-md,
      [data-timeline-row-id*=":op:reasoning:"] > div, ${composer}, [data-classic-glass-pill]) {
      background:rgb(from var(--wallpaper-surface) r g b / 1)!important;
      backdrop-filter:none!important;
      &:is(${userBubble}) { background:rgb(from var(--wallpaper-surface-user) r g b / 1)!important }
      &[data-promptbox] { background:rgb(from var(--wallpaper-surface-strong) r g b / 1)!important }
    }
  }
  ${surface("profile", '[data-chat-wallpaper="settings"] :is([data-peek-hero],[data-peek-back],[data-peek-section])')}
  ${surface("live", chat + ' [data-timeline-row-id*=":op:reasoning:"] > div')}
  ${surface("live", chat + ' [data-timeline-row-id] > div.rounded-md:has(> [class~="group/timeline-row"] [data-motion=shine])')}
  ${surface("messages", chat + " " + userBubble, "--wallpaper-surface-user")}
  ${surface("replies", chat + " " + bubble)}
  ${surface("activity", '[data-chat-wallpaper="chat"] ' + activityCard)}
  ${surface("results", chat + " " + bubble + " [data-result-card]")}
  ${surface("composer", chat + " [data-app-composer] form[data-promptbox]", "--wallpaper-surface-strong")}
  ${surface("composer", '[data-chat-wallpaper="chat"] [data-role-chat-page] [data-app-composer] form[data-promptbox]', "--wallpaper-surface-strong")}
  ${surface("pill", "[data-chat-wallpaper] [data-classic-glass-pill]:not([data-bot-header-center])")}
  ${surface("helpers", "[data-chat-wallpaper] [data-bot-header-center][data-classic-glass-pill]")}
  ${surface("labels", chat + ` :is(
    [data-message-column] [class~="group/message"] > .mb-1 > span,
    [data-chief-divider] > span:not(:empty), [data-chief-history-stack] > div > button,
    [data-message-column]:is(:hover,:focus-within) > .relative:has(button) > div,
    [data-message-column] > .relative > [data-menu-open])`)}
  ${surface("scroll", `[data-chat-wallpaper] ${chatFooter} button:not(form *)`, "--wallpaper-surface-strong")}
  ${surface("sample", "[data-wallpaper-preview] [data-wallpaper-sample]")}
  ${surface("sheet", "[data-wallpaper-editor] [data-wallpaper-sheet]", "--wallpaper-surface-strong")}
  ${surface("profile", "[data-chat-wallpaper] [data-bot-settings]", "--wallpaper-surface-strong")}
  ${surface("history", "[data-chat-wallpaper] [data-hotz-history]", "--wallpaper-surface-strong")}
  ${surface("newChat", "[data-chat-wallpaper] :is([data-role-chat-pill],[data-role-chat-surface])", "--wallpaper-surface-strong")}
  html:not(${glassEnabled("drawer")}) [data-app-shell]:has(> [data-wallpaper-art]) [data-sidebar="panel"] {
    background:var(--sidebar)!important; backdrop-filter:none!important;
  }
}
}
@keyframes wallpaper-answer-in { from { opacity:0; transform:translateY(6px) } }
@media (forced-colors:active) {
  [data-chat-wallpaper], [data-wallpaper-art] { background-image:none!important }
  [data-chat-wallpaper], [data-wallpaper-editor] {
    --wallpaper-surface:Canvas!important; --wallpaper-surface-strong:Canvas!important;
    --wallpaper-surface-user:Canvas!important; --wallpaper-text:CanvasText!important;
    --wallpaper-text-muted:CanvasText!important; --wallpaper-border:CanvasText!important;
  }
}
`;
