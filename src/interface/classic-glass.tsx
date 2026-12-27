import { useLayoutEffect, useRef } from "react";

// The host owns the title bar and transcript. Keep the Classic header marker,
// style the bot pill and ignore accidental blank header clicks without painting
// a full-width header cover.
export function HeaderGlass() {
  const glass = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const row = glass.current?.parentElement;
    const header = row?.parentElement;
    if (!row || !header?.matches("header")) return;
    // Compact BB places a full-size scroll button behind the row and also
    // scrolls on unhandled background clicks. Leave keyboard activation intact.
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      const backdrop = row.previousElementSibling;
      if (!event.detail || !(target instanceof Element) || !backdrop?.matches("button.absolute.inset-0")) return;
      if (backdrop.contains(target)) event.stopPropagation();
      else if (!target.closest('button, a, input, textarea, select, [role="button"], [role="link"], [contenteditable]'))
        event.preventDefault();
    };
    header.addEventListener("click", onClick);
    return () => header.removeEventListener("click", onClick);
  }, []);

  return <>
    <style>{`
      [data-classic-glass-header] { display:none }
      @media (min-width:768px) and (pointer:fine) {
        [data-app-shell][data-framed] [data-bot-header-center]:is([data-classic-glass-pill], :has(> button[data-classic-glass-pill])) {
          top:calc(50% - 3px) !important;
          align-items:center;
          & > button { height:32px; min-height:0; margin-block:0 }
        }
      }
      [data-classic-glass-pill] {
        -webkit-app-region:no-drag; background:var(--classic-pill-tint,var(--background));
        border:1px solid var(--classic-pill-border,var(--border)); color:var(--foreground);
      }
      /* Extend both targets over the solid rim without growing the 44px row. */
      [data-bot-header-center][data-classic-glass-pill] > button {
        margin-block:-1px;
      }
      [data-bot-header-center]:has(> button[data-classic-glass-pill]) { display:flex }
      [data-classic-glass-pill]:focus-visible, [data-classic-glass-pill] > [data-bot-header-pill]:focus-visible {
        outline:2px solid var(--foreground); outline-offset:-3px;
      }
    `}</style>
    <span ref={glass} data-classic-glass-header="" aria-hidden="true" />
  </>;
}

// Keep the host's New thread, rail, scrollbar and footer outside the pane.
export function SidebarGlass() {
  return <style>{`
    /* The plain chat's composer fade stacks over the desktop drawer at 19.
       Match Focus's mobile layer even when wallpaper isn't isolating the shell. */
    #focus-layout > #focus-bot-threads { z-index:31 }
    /* Focus detaches the sidebar and removes the inset's negative title-bar margin. */
    [data-app-shell][data-framed][data-fl-mode] {
      & > [data-sidebar="inset"] {
        height:100%;
        mask-image:var(--bb-window-card-mask);
        clip-path:inset(0 round 0 0 var(--bb-frame-card-radius) var(--bb-frame-card-radius));
        &::before, & > [data-sidebar="inset-edge"] { border-radius:var(--bb-frame-card-radius) }
        &::after { display:none }
      }
      & [data-sidebar="panel"] {
        background:var(--sidebar); padding-right:1px;
        & [data-sidebar="collapsible-body"] {
          background:transparent; border-color:transparent; border-radius:0; clip-path:none;
        }
      }
    }
    /* The phone drawer is one sheet. BB's strip, header and footer share it with
       the list, so nothing inside draws its own pane or edge. */
    @media (max-width:767px) {
      [data-sidebar="panel"]:has([data-classic-sidebar]) {
        --row-inset:8px;
        & [data-testid="sidebar-navigation-rail"], & [data-testid="sidebar-navigation-rail"] ~ div { background:transparent }
        & [data-classic-sidebar] {
          background:none!important; border:0; border-radius:0; box-shadow:none!important;
          &::before { display:none }
        }
        /* The lens covers the panel's own border. */
        &:has(> [data-wallpaper-lenses]) > [data-sidebar="sidebar"] { box-shadow:1px 0 color-mix(in oklab,var(--sidebar-foreground) 12%,transparent) }
        /* A hairline ends the list. BB's fade is a solid colour, which would band over glass. */
        & [data-overflow-fade-tone="sidebar"] { display:none }
        & [data-sidebar="footer"] { box-shadow:inset 0 .5px color-mix(in oklab,var(--sidebar-foreground) 16%,transparent) }
        & [data-testid="app-sidebar-top-reserve-row"] {
          padding-inline:var(--row-inset);
          & > [data-sidebar-header-slot] + div { gap:0; & > button { width:44px; height:44px; border-radius:99px } }
        }
        & [data-simple-tools] {
          padding-inline:1px;
          & input { font-size:16px; &::placeholder { color:var(--muted-foreground); opacity:1 } }
        }
      }
    }
    /* Narrower drawers can't fit a bot's name beside three full tap targets at the normal size. */
    @media (max-width:401px) {
      [data-sidebar="panel"]:has([data-classic-sidebar]) {
        --row-inset:2px;
        & [data-classic-sidebar] {
          --row-face:3px; --row-gap:4px; --row-lead:2px; --row-dot:18px; --row-zoom:.875; --chief-zoom:.8;
          & [data-agent] > div > a > span.flex-1 { letter-spacing:-.01em }
        }
      }
    }
    [data-classic-sidebar] {
      position:relative; flex:1 0 auto; min-width:0; margin:5px 3px 7px 8px;
      border-radius:21px; background:var(--sidebar); border:1px solid var(--sidebar-border);
      & [data-simple-tools] {
        padding:9px 9px 0;
        & > div:first-child {
          min-height:36px; padding-left:12px; background:color-mix(in oklab,var(--sidebar-foreground) 5%,var(--sidebar));
        }
      }
      & [data-simple-roster] { padding:8px 8px 12px }
      & [data-agent=Chief] {
        padding:0;
        & > div:has(> a) { gap:0; border-radius:99px }
        @supports (backdrop-filter:blur(1px)) {
          @media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
            & > div:has(> a) {
              background-image:linear-gradient(#ffffff17,#ffffff0b);
              box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--sidebar-foreground) 11%,transparent),inset 0 1px 0 #ffffff1f;
            }
          }
        }
        & > div:has(> a[aria-current=page]) { background-color:var(--sidebar-accent) }
        & > div > a {
          min-height:52px; flex-direction:row; justify-content:flex-start; gap:8px;
          border-radius:99px; padding:0 0 0 6px;
          & > span:last-child { font-size:14px; margin:0 }
        }
        & > div > a[aria-current=page] { background:transparent }
      }
      & [data-bots-label] { margin:10px 0 2px; padding-left:9px; font-size:12px; color:var(--muted-foreground) }
      & li[data-agent] {
        & > div:has(> a) { gap:0 }
        & > div > a { padding-inline:4px 0; gap:6px }

        & > div:has(> a[aria-current=page]) { background:var(--sidebar-accent); border-radius:99px }
        & > div > a { border-radius:99px }
        & > div > a[aria-current=page] { background:transparent }
      }
      & [data-thread-picker] {
        width:44px; height:44px; border-radius:50%; background:transparent;
        color:color-mix(in oklab,var(--sidebar-foreground) 83%,var(--sidebar));
        & > span { display:grid; place-items:center; width:27px; height:27px; border-radius:50% }
        &:is([data-highlighted],:focus-visible,[aria-expanded=true]) > span {
          background:var(--picker-glass,var(--sidebar-accent)); box-shadow:var(--picker-rim,none);
        }
      }
      @media (min-width:768px) and (any-pointer:coarse) {
        & [data-simple-roster] { padding-inline:6px }
        & [data-agent=Chief] > div > a { gap:6px; padding:0 0 0 4px }
        & li[data-agent] { margin-inline:-3px }
        & li[data-agent] > div > a { gap:5px; padding:0 0 0 3px }
      }
      @media (max-width:767px), (any-pointer:coarse) {
        & [data-sidebar-more] [role=menu] { max-width:calc(86vw - 90px) }
      }
      /* Phone rows share one grid: faces, then names, then +, ⋯ and history.
         A row without ⋯ keeps its gap, and the heading has only +. */
      @media (max-width:767px) {
        --row-face:8px; --row-gap:12px; --row-lead:4px; --row-dot:22px;
        margin-inline:var(--row-inset,8px);
        & [data-simple-roster] { padding-inline:0 }
        & :is([data-agent=Chief],li[data-agent]) > div {
          & > a {
            gap:var(--row-gap); padding:0 0 0 var(--row-face);
            & > span.flex-1 { font-size:13px }
          }
          & > [data-new-chat]:not(:has(+ [data-bot-actions])) { margin-right:44px }
        }
        & div[data-agent=Chief] > div {
          & > a {
            gap:calc(var(--row-gap) - var(--row-lead)); padding-left:calc(var(--row-face) - var(--row-lead));
            & > span:first-child { display:flex; zoom:var(--chief-zoom,1) }
          }
        }
        /* Match Chief: status sits on the face, so it never squeezes the name. */
        & li[data-agent] > div > a {
          position:relative;
          & > :first-child { zoom:var(--row-zoom,1) }
          & > [data-trailing-dot] {
            position:absolute; left:calc(var(--row-face) + var(--row-dot)); top:5px; width:12px; height:12px;
            box-shadow:0 0 0 2px var(--sidebar);
          }
        }
        & [data-thread-picker] svg { stroke-width:1.6 }
        & [data-bots-label] {
          margin-inline:0; padding-left:var(--row-face); font-size:13px;
          & > button { margin-right:88px }
          & svg { width:16px; height:16px }
        }
        & [data-other-threads] > div > button {
          gap:var(--row-gap); padding-left:var(--row-face); font-size:13px;
          & > span:first-child { zoom:var(--row-zoom,1) }
          & > svg { width:16px; height:16px; stroke-width:1.6 }
        }
        & [data-roster-subthread] .text-\\[10px\\] { font-size:11px }
      }
      & :is(a,button):focus-visible { outline:2px solid var(--sidebar-foreground); outline-offset:-2px }
    }
  `}</style>;
}
