import type { Choice } from "./choices";

const tint = "linear-gradient(var(--hotz-glass-tint,transparent),var(--hotz-glass-tint,transparent))";

const pill = `{
  backdrop-filter:blur(var(--hotz-blur,16px)) saturate(var(--hotz-saturation,140%));
  background:
    radial-gradient(ellipse 55% 95% at 24% 0%,#ffffff21,transparent),
    linear-gradient(160deg,#ffffff10,transparent 52%,#ffffff06),
    color-mix(in oklab,var(--classic-pill-tint,var(--background)) 54%,transparent);
  &:where(:not([data-chat-wallpaper] *)) {
    background:
      radial-gradient(ellipse 55% 95% at 24% 0%,#ffffff21,transparent),
      linear-gradient(160deg,#ffffff10,transparent 52%,#ffffff06),
      ${tint},
      color-mix(in oklab,var(--classic-pill-tint,var(--background)) 54%,transparent);
  }
  border-color:color-mix(in oklab,var(--foreground) 12%,transparent);
  box-shadow:var(--hotz-rim,inset 0 1px 3px #ffffff25,inset 0 -1px 4px #a9cffe1c,0 2px 8px #0001);
  &:hover { border-color:color-mix(in oklab,var(--foreground) 23%,transparent) }
}`;

const pickerRim = "inset 0 0 0 1px #90a2b665,inset 0 1px 1px #ffffff80,inset -1px -2px 4px #c8e0fc52,0 2px 5px #0002";

const selected = `{
  backdrop-filter:blur(var(--hotz-blur,14px)) saturate(var(--hotz-saturation,135%));
  background:radial-gradient(ellipse 24% 65% at 11% 0%,#ffffff59,transparent),
    ${tint},
    radial-gradient(ellipse 29% 110% at 76% 103%,#e5a1692b,transparent),
    linear-gradient(155deg,#b1cfed24,transparent 55%,#b0c9e318),
    color-mix(in oklab,var(--sidebar-foreground) 6%,transparent);
  box-shadow:var(--hotz-rim,inset 0 0 0 1px #98b2ce55,inset 0 1px 2px #ffffff73,inset 0 -2px 6px #c3daf329,0 3px 9px #0001);
}`;

const profile = `{
  backdrop-filter:blur(var(--hotz-blur,14px)) saturate(var(--hotz-saturation,125%));
  background-image:linear-gradient(155deg,#adcfff16,transparent 55%,#b0c9e309);
  &:where(:not([data-chat-wallpaper] *)) { background-image:linear-gradient(155deg,#adcfff16,transparent 55%,#b0c9e309),${tint} }
  box-shadow:var(--hotz-rim,inset 0 1px 0 #ffffff24,inset 0 0 0 1px #8d9eaf30,0 3px 10px #00000008);
}`;

export const material = {
  header: `
/* The framed desktop paints the seam above the chat on a separate edge.
   Its one-pixel sidebar extension stops at the foot of the title bar. */
[data-framed] > [data-sidebar="inset"]:has([data-classic-glass-header]) > [data-sidebar="inset-edge"] {
  border-top-color:transparent;
}
[data-framed] > [data-sidebar="inset"]:has(> [data-sidebar="inset-edge"]):has([data-classic-glass-header])::after {
  mask-image:linear-gradient(transparent 25%,#0002 70%,#0008);
}
header:has(> [data-testid="app-page-header-content-row"] > [data-classic-glass-header]) {
  border-bottom-color:transparent;
}
`,
  pill: `
[data-classic-glass-pill]:where(:not([data-bot-header-center])) ${pill}
`,
  helpers: `
[data-classic-glass-pill]:where([data-bot-header-center]) ${pill}
[data-bot-header-center][data-classic-glass-pill] {
  border-block-width:0;
  & > button { margin-block:0 }
}
`,
  replies: `
[data-split-pane-id]:has([data-classic-glass-header]) {
  /* Only repaint an existing top-level assistant bubble directly after NEW. */
  & [data-thread-window][data-bb-chat-bubbles="on"]
    [data-timeline-row-list="top-level"]:not([data-earlier-chief-chat] *)
    > [data-timeline-items] > [data-scroll-landmark-id="thread-unread-divider"]
    + [data-timeline-row-id] > [data-message-column="assistant"] > [data-sidebar-swipe-selectable] {
    background-color:color-mix(in oklab,var(--bb-bubble-tint) 4%,var(--background));
    background-image:linear-gradient(125deg,#a1b6cf07,transparent 52%,#a1b6cf04);
    &:where(:not([data-chat-wallpaper] *)) { background-image:linear-gradient(125deg,#a1b6cf07,transparent 52%,#a1b6cf04),${tint} }
    border-color:color-mix(in srgb,var(--foreground) 10%,transparent);
  }
}
`,
  composer: `
[data-split-pane-id]:has([data-classic-glass-header]) {
  /* The merged Chief chat uses a secondary composer. Leave decisions,
     queued edits, custom editors and the footer in their native layers. */
  & [data-thread-window] :is([data-app-composer-role="primary"],[data-chief-view] [data-app-composer-role="secondary"])
    > [data-follow-up-composer-anchor] > [data-follow-up-composer]:not([hidden])
    > [data-composer-box] > [data-bb-plugin="bb--composer"] > form[data-promptbox] {
    --glass-smoke:color-mix(in srgb,var(--background) 92%,#8896a6);
    border-color:transparent;
    background:
      radial-gradient(ellipse 66% 20px at 25% 0%,#b6cce114,transparent) padding-box,
      linear-gradient(140deg,#9baec408,transparent 48%,#9baec407) padding-box,
      linear-gradient(var(--glass-smoke),var(--glass-smoke)) padding-box,
      radial-gradient(ellipse 66% 3px at 29% 0%,#d1deec80,transparent) border-box,
      color-mix(in srgb,var(--foreground) 14%,var(--background)) border-box;
    &:where(:not([data-chat-wallpaper] *)) {
      background:
        radial-gradient(ellipse 66% 20px at 25% 0%,#b6cce114,transparent) padding-box,
        linear-gradient(140deg,#9baec408,transparent 48%,#9baec407) padding-box,
        ${tint} padding-box,
        linear-gradient(var(--glass-smoke),var(--glass-smoke)) padding-box,
        radial-gradient(ellipse 66% 3px at 29% 0%,#d1deec80,transparent) border-box,
        color-mix(in srgb,var(--foreground) 14%,var(--background)) border-box;
    }
    & [data-promptbox-editor-content] .is-editor-empty:first-child::before { opacity:1 }
  }
}
`,
  profile: `
[data-classic-profile] [data-bot-settings] ${profile}
`,
  history: `
[data-classic-profile] [data-hotz-history] ${profile}
`,
  pickers: `
[data-classic-sidebar] {
  --picker-glass:radial-gradient(ellipse 48% 40% at 20% 8%,#fff9,transparent),
    ${tint},
    linear-gradient(145deg,#b1c7e133,transparent 58%,#cde2ff40),color-mix(in oklab,var(--sidebar-foreground) 7%,transparent);
  --picker-rim:var(--hotz-rim,${pickerRim});
}
`,
  sidebar: `
[data-classic-sidebar] {
  border-color:transparent;
  background:
    ${tint},
    radial-gradient(ellipse 58% 24% at 79% 11%,#7ca5d929,transparent),
    radial-gradient(ellipse 54% 18% at 72% 39%,#e5a16e1a,transparent),
    radial-gradient(ellipse 40% 34% at 48% 73%,#668eba1a,transparent),
    linear-gradient(119deg,#ffffff0a,transparent 32%,#8ab7ea08 64%,transparent),
    color-mix(in oklab,var(--background) 80%,transparent);
  box-shadow:var(--hotz-rim,inset 0 0 0 1px #98afc651,inset 0 1px 7px #c5d8ee22,inset 0 0 24px #b8d1f018,0 4px 12px #0002);
  &::before {
    opacity:var(--hotz-glint,1); content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
    background:radial-gradient(ellipse 32px 14px at 3% 0%,#ffff,#ffffff38 45%,transparent),
      radial-gradient(ellipse 30px 14px at 97% 100%,#ffff,#ffffff38 45%,transparent),
      linear-gradient(110deg,#fff1,transparent 16% 84%,#a3c8f51a);
    box-shadow:var(--hotz-rim,inset 0 1px 1px #ffffff60,inset 0 -1px 1px #d7eaff4a);
  }
}
`,
  tools: `
[data-classic-sidebar] {
  & [data-simple-tools] > div:first-child:not(:focus-within) {
    background:${tint},color-mix(in oklab,var(--sidebar-foreground) 4%,transparent);
    box-shadow:var(--hotz-rim,inset 0 0 0 1px color-mix(in oklab,var(--sidebar-foreground) 11%,transparent));
  }
  & [data-sidebar-more] [role=menu] {
    background-image:${tint};
    box-shadow:var(--hotz-rim,${pickerRim},0 5px 14px #0002);
  }
}
`,
  chief: `
[data-classic-sidebar] [data-agent=Chief] > a[aria-current=page] ${selected}
`,
  bot: `
[data-classic-sidebar] li[data-agent] > div:has(> a[aria-current=page]) ${selected}
`,
  notice: `
[data-chief-busy] {
  backdrop-filter:blur(var(--hotz-blur,16px)) saturate(var(--hotz-saturation,135%));
  background:${tint},linear-gradient(115deg,#88baff1c,transparent 46%,#e3ab7812), color-mix(in oklab,var(--popover) 86%,transparent);
  box-shadow:var(--hotz-rim,inset 0 1px 1px #ffffff38,0 3px 10px #0001);
}
`,
  sheet: `
[data-wallpaper-sheet] { background:${tint},var(--wallpaper-surface,#101c19); backdrop-filter:blur(var(--hotz-blur,28px)) saturate(var(--hotz-saturation,120%)); box-shadow:var(--hotz-rim,inset 0 1px 1px #ffffff12); }
`,
  newChat: `
[data-chat-wallpaper] [data-role-chat-pill] { backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-blur))) }
[data-role-chat-surface] { backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-blur))) saturate(var(--hotz-saturation,120%)) }
`,
  harness: `
[data-harness-tile] {
  backdrop-filter:blur(var(--hotz-blur,16px)) saturate(var(--hotz-saturation,160%));
  &:where(:not([data-chat-wallpaper] *)) { background-image:${tint}!important }
}
`,
} satisfies Partial<Record<Choice, string>>;
