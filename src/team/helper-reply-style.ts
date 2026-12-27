const row = '[data-timeline-row-id]:has(> .rounded-md > [class~="group/timeline-row"] [data-bot-reply])';
export const replyStyle = `
${row} {
  position:relative;
  &:is(:hover,:focus-within) { z-index:1 }
  & > [aria-label="Message metadata"] { justify-content:flex-start; margin-bottom:0 }
  & [data-reply-root] { display:flex; gap:8px; align-items:center; font-size:var(--text-sm,14px); height:32px; padding:0 10px 0 8px; border-radius:12px; background:var(--background); color:var(--foreground) }
  & [data-reply-root] > span:last-child, & [data-reply-finished] { color:color-mix(in srgb,var(--foreground) 66%,transparent); font-weight:400 }
  &:has([data-bot-reply][data-branch]) {
    padding-left:28px; padding-bottom:8px; margin-bottom:-8px;
    & [data-reply-root] { margin-left:-28px }
    &::before, &::after { content:""; position:absolute; left:17px; top:0; width:14px; border-left:1px solid var(--muted-foreground); opacity:.55; pointer-events:none }
    &::before { height:22px; border-bottom:1px solid var(--muted-foreground); border-bottom-left-radius:10px }
    &:has([data-reply-root])::before { top:32px }
    &::after { top:0; bottom:0 }
    &:has([data-reply-root])::after { top:32px }
    &:has([data-branch="last"])::after { display:none }
  }
  & > .rounded-md {
    &:has([aria-expanded=false]) { width:fit-content !important; max-width:calc(100% - 16px) !important }
    & [data-reply-finished] { margin-left:-8px }
    & button > span [data-bot-reply] { pointer-events:none }
    & > [class~="group/timeline-row"] button:focus-visible { outline:2px solid var(--ring); outline-offset:-2px; border-radius:12px }
    & > [class~="group/timeline-row"] {
      & > :is(button,div) { overflow:visible; min-height:44px; padding:0 8px; display:flex; align-items:center; width:100% }
      & > button > svg, & svg[data-icon] { display:none }
      & > :is(button,div) > span { width:100% }
      & span:has(> [data-bot-reply]) { position:relative; display:flex; width:100%; overflow:visible }
      /* The original link remains tabbable and covers the face. Its text
         and BB's status still name the native disclosure for screen readers. */
      & svg + span:has(+ [data-bot-reply]) {
        position:absolute; z-index:1; top:0; left:10px; height:44px; width:44px; overflow:hidden;
        & a { display:block; width:100%; height:100%; flex:none; text-indent:-9999px }
        & a:focus-visible { outline:2px solid var(--ring); outline-offset:-2px; border-radius:10px }
      }
      & [data-bot-reply] {
        min-width:0; flex:1; color:var(--foreground); --dot:var(--destructive,#df574f);
        &[data-bot-reply="Needs attention"] { --dot:#e08a00 }
        &[data-bot-reply="Interrupted"] { --dot:var(--muted-foreground) }
        & > :first-child { display:flex; align-items:center; gap:12px; min-height:44px; width:100%; padding-left:22px; font:inherit; position:relative; text-align:left }
        & [data-reply-title] { min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
        & [data-reply-dot] { position:absolute; left:2px; width:8px; height:8px; border-radius:50%; background:var(--dot); @media (forced-colors:active) { background:ButtonText } }
        & [data-reply-dot] > span { display:none; position:absolute; z-index:2; left:-6px; bottom:calc(100% + 6px); color:var(--foreground); background:var(--background); white-space:nowrap; padding:3px 8px; border-radius:6px; box-shadow:0 0 0 1px var(--border) }
        & [data-reply-status] { display:none; color:color-mix(in srgb,var(--dot) 52%,var(--foreground)); padding:0 0 4px 22px }
      }
      &:has([aria-expanded=false]):is(:hover,:has(:focus-visible)) {
        @media (min-width:768px) { & [data-reply-dot] > span { display:block } }
        /* Phone rows clip overflow. Keep the label inside the focused row. */
        @media (max-width:767px) { & [data-reply-status] { display:block } }
      }
      &:has([aria-expanded=true]) {
        & [data-reply-status] { display:block }
        & [data-reply-title] { white-space:normal; overflow-wrap:anywhere }
      }
      &:has([aria-expanded=false]) + div { height:0 !important; visibility:hidden; overflow:hidden !important }
    }
  }
}
`;
