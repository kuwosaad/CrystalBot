export const styles = `
[data-sidebar=panel][data-state=closed]:has([data-fl-usage]) *:not([data-fl-usage],[data-fl-usage] *){visibility:hidden!important}
[data-fl-usage]:popover-open{
 position:fixed!important;inset:auto auto max(84px,12dvh) max(8px,min(var(--fl-popup,82px),calc(50vw - 165px)))!important;
 width:min(330px,calc(100vw - 16px))!important;max-width:none!important;max-height:72dvh;overflow:auto;
 margin:0!important;padding:10px;border:1px solid var(--border);border-radius:18px;
 background:var(--popover);color:var(--popover-foreground);box-shadow:0 8px 30px #0003
}
[data-fl-mode=dock] [data-sidebar=panel] [data-fl-usage]:popover-open,
[data-fl-mode=dock] [data-sidebar=panel] [data-fl-usage]:popover-open *{visibility:visible!important;pointer-events:auto}
[data-fl-usage] .usage-tracker-sidebar__details{position:static;width:100%;max-width:none;margin:0}
[data-fl-usage]:has(.usage-tracker-sidebar__details) .usage-tracker-sidebar__strip{display:none}
@media(max-width:767px){
 [data-fl-usage]:popover-open{box-sizing:border-box}
 [data-fl-usage] button{min-height:44px;min-width:44px}
 [data-fl-usage] [data-provider-usage-header]{height:auto;flex-wrap:wrap;justify-content:flex-end}
 [data-fl-usage] [role=tablist]{flex:1 0 100%;flex-wrap:wrap}
}
[data-fl-mode] [data-bot-header-center]:has(> [data-bot-header-pill="Chief"]){border-radius:999px}
[data-focus-switch],#focus-layout button {
  display:flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;
  color:inherit;font:inherit;font-size:13px;border:none;background:transparent;
  border-radius:16px;min-height:34px;padding:5px 9px;-webkit-app-region:no-drag
}
[data-fl-controls]{display:flex;align-items:center;gap:5px;margin:5px 10px 0;flex:none;position:sticky;top:0;z-index:12;padding:3px;border-radius:20px;background:var(--sidebar,var(--background))}
[data-focus-switch]:first-child{flex:1}
[data-focus-switch] { flex-shrink:0;background:color-mix(in srgb,currentColor 6%,transparent) }
#focus-layout [hidden] { display:none!important }
#focus-layout { color:var(--sidebar-foreground,var(--foreground)) }
@media(forced-colors:none){
 body:has([data-app-shell] > [data-wallpaper-art]) #focus-layout{color:#f5f9ff}
}
#focus-layout nav,#focus-layout section {
  position:fixed;z-index:19;left:var(--fl-edge,14px);top:50%;transform:translateY(-50%);
  background:var(--sidebar,var(--background));
  box-shadow:inset 0 0 0 1px var(--sidebar-border,var(--border)),0 12px 30px rgb(0 0 0 / 18%);
  display:flex;flex-direction:column;padding:10px 7px;gap:4px;border-radius:32px;max-height:88dvh
}
/* Snap the space left after the fixed controls to whole avatar rows. */
body:has([data-fl-mode]){--fl-rail:58px}
#focus-layout nav {width:var(--fl-rail,58px);top:52.5dvh;max-height:calc(100dvh - 112px);max-height:max(208px,calc(round(down,100dvh - 273px,47px) + 161px))}
#focus-layout .fl-bots{scroll-snap-type:y mandatory;overscroll-behavior:contain}
#focus-layout .fl-bots button{scroll-snap-align:start}
#focus-layout [data-fl-blink]{transform:none!important;transform-origin:0 0;animation:fl-blink 4.3s infinite,fl-look 7s ease-in-out infinite}
@keyframes fl-look{0%,32%,76%,100%{translate:0 0}10%,25%{translate:1.8px -.8px}54%,68%{translate:-1.6px .5px}}
@keyframes fl-blink{0%,45%,50%,100%{scale:1}47%{scale:1 .08}}
#focus-layout [data-fl-work-gaze]{transform:none!important;animation:fl-work-gaze 15s ease-in-out infinite}
#focus-layout [data-fl-work-gaze] [data-fl-blink]{animation-name:fl-blink}
@keyframes fl-work-gaze{
  0%,20%,43%,64%,92%,100%{translate:0 0}
  25%,38%{translate:.7px -3.4px}
  49%,59%{translate:3.8px -.5px}
  72%,85%{translate:-3.8px -.5px}
}
@media(prefers-reduced-motion:reduce){#focus-layout [data-fl-blink],#focus-layout [data-fl-work-gaze]{animation:none}}
#focus-layout .fl-bots{display:flex;flex-direction:column;overflow:auto;scrollbar-width:none;min-height:44px;gap:3px}
#focus-layout nav button {flex:none;position:relative;width:44px;height:44px;border-radius:50%;padding:4px}
#focus-layout button:hover,#focus-layout button:focus-visible,[data-focus-switch]:hover,#focus-layout [aria-current=page]{background:color-mix(in srgb,currentColor 11%,transparent)}
#focus-layout .fl-bots button[aria-current=page]{box-shadow:inset 0 0 0 .5px color-mix(in srgb,currentColor 20%,transparent)}
#focus-layout .fl-rows button:is(:active,[aria-current=page]){background:color-mix(in srgb,currentColor 15%,transparent);box-shadow:inset 3px 0 color-mix(in srgb,currentColor 65%,transparent);font-weight:600}
#focus-layout .fl-rows button[aria-current=page]{position:relative;padding-right:28px}
#focus-layout .fl-rows button[aria-current=page]::after{content:"✓";position:absolute;right:10px}
@media(min-width:768px){
 /* Bridge the transparent gap even when crossing it slowly. */
 #focus-layout section:not([data-pinned])::before{content:"";position:absolute;right:100%;top:0;bottom:0;width:17px}
}
#focus-layout .fl-bots svg,#focus-layout .fl-bots img{width:32px!important;height:32px!important;border-radius:50%}
#focus-layout .fl-bots [data-busy]::after{content:"";position:absolute;right:3px;bottom:4px;border:2px solid var(--sidebar,var(--background));background:#5ce4bb;width:10px;height:10px;border-radius:50%}
#focus-layout section {
  color:var(--foreground,inherit);
  --soft:color-mix(in srgb,currentColor 73%,transparent);
  --branch:color-mix(in srgb,currentColor 30%,transparent);
  --amber:color-mix(in srgb,var(--warning,#e08a00) 60%,#e8a52f);
  top:11dvh;transform:none;left:var(--fl-popup,82px);height:min(78dvh,820px);width:clamp(284px,27vw,343px);
  max-height:78dvh;padding:12px 10px 10px;gap:0;border-radius:22px;box-sizing:border-box;font-size:.875rem
}
@media(forced-colors:none){
 body:has([data-app-shell] > [data-wallpaper-art]) #focus-layout section{color:var(--foreground,inherit);background:var(--background)}
}
#focus-layout section button{font-size:inherit;min-height:44px;box-sizing:border-box}
#focus-layout .fl-bar{display:flex;align-items:center;padding:0 0 6px 10px;flex:none}
#focus-layout strong{flex:1;min-width:0;font-size:1.0625rem;font-weight:600;overflow-wrap:anywhere}
#focus-layout .fl-bar button,#focus-layout [data-fold]{width:44px;flex:none;border-radius:50%;color:var(--soft)}
#focus-layout .fl-bar [aria-pressed=true]{background:color-mix(in srgb,currentColor 12%,transparent);color:inherit}
#focus-layout .fl-rows{overflow:auto;scrollbar-width:thin;overscroll-behavior:contain;flex:1;min-height:0}
#focus-layout .fl-card{background:color-mix(in srgb,currentColor 6%,transparent);border-radius:16px;padding:4px;margin-bottom:8px}
#focus-layout .fl-head{display:flex;align-items:flex-start;position:relative}
#focus-layout .fl-chat,#focus-layout .fl-more,#focus-layout .fl-new{
  text-align:left;justify-content:flex-start;line-height:1.4;border-radius:12px;white-space:normal;overflow-wrap:anywhere;padding:11px 10px
}
#focus-layout .fl-chat{flex:1;min-width:44px;gap:10px;align-items:flex-start}
#focus-layout .fl-chat>span{min-width:0;flex:1}
#focus-layout .fl-card>.fl-head>.fl-chat{font-weight:500}
#focus-layout :is(.fl-old,.fl-child) .fl-chat{color:color-mix(in srgb,currentColor 88%,transparent)}
#focus-layout .fl-chat small,#focus-layout .fl-label{display:block;font-size:.78125rem;color:var(--soft);font-weight:400}
#focus-layout .fl-chat small{margin-top:1px}
#focus-layout .fl-chat .fl-wait{color:color-mix(in srgb,var(--amber) 52%,currentColor)}
#focus-layout .fl-dot{width:8px;height:8px;border-radius:50%;flex:none;margin-top:calc(.7em - 4px);box-shadow:inset 0 0 0 1.5px var(--soft)}
#focus-layout .fl-dot:is([data-status="Needs you"],.fl-ring,[data-status=Unread]){box-shadow:none}
#focus-layout .fl-dot[data-status="Needs you"]{background:var(--amber)}
/* An open ring, still or turning. It keeps the footprint of the 8px dots. */
#focus-layout .fl-ring{
  box-sizing:border-box;width:10px;height:10px;border-radius:50%;
  border:2px solid var(--success,#22a06b);border-left-color:color-mix(in srgb,var(--success,#22a06b) 28%,transparent)
}
#focus-layout .fl-dot.fl-ring{margin:calc(.7em - 5px) -1px 0}
/* Amber (needs you) or blue (new result) stays put inside the ring while work goes on. */
#focus-layout .fl-ring:is(.fl-ask,.fl-result){width:14px;height:14px;background:radial-gradient(circle,var(--core) 2.75px,transparent 3.25px)}
#focus-layout .fl-ask{--core:var(--amber,#e08a00)}
#focus-layout .fl-result{--core:var(--info,#1084fe)}
#focus-layout .fl-dot.fl-ask{margin:calc(.7em - 7px) -3px 0}
#focus-layout .fl-face-ring{position:absolute;right:1px;bottom:2px;padding:2px;border-radius:50%;background:var(--sidebar,var(--background))}
#focus-layout .fl-face-ring .fl-ring{display:block}
/* The covered sidebar keeps its own ring. Don't turn what nobody sees. */
[data-fl-mode=dock] [data-sidebar=panel] [data-working-ring]{animation:none}
#focus-layout .fl-dot[data-status=Unread]{background:var(--info,#1084fe)}
#focus-layout .fl-answer{
  align-self:center;margin-right:6px;padding:0 13px;font-size:.8125rem;font-weight:500;border-radius:22px;
  border-block:6px solid transparent;background:color-mix(in srgb,currentColor 10%,transparent) padding-box
}
#focus-layout .fl-answer:hover,#focus-layout .fl-new:hover{background-color:color-mix(in srgb,currentColor 16%,transparent)}
#focus-layout [data-fold][aria-expanded=true] svg{transform:rotate(180deg)}
/* The trunk starts under the dot, 10px of padding plus the 4px radius. */
#focus-layout .fl-child{position:relative;margin-left:24px}
#focus-layout .fl-child::before,#focus-layout .fl-child:not(:last-child)::after,
#focus-layout .fl-head:has(+.fl-child)::after{
  content:"";position:absolute;pointer-events:none;border:0 solid var(--branch);top:0;left:-11px
}
#focus-layout .fl-child::before{width:20px;height:calc(12px + .7em);border-width:0 0 1.5px 1.5px;border-bottom-left-radius:10px}
#focus-layout .fl-child:not(:last-child)::after{bottom:0;border-left-width:1.5px}
#focus-layout .fl-head:has(+.fl-child)::after{left:13px;top:calc(16px + .7em);bottom:0;border-left-width:1.5px}
#focus-layout .fl-label{padding:8px 10px 2px;line-height:1.25}
#focus-layout .fl-active>.fl-label{padding-bottom:6px}
#focus-layout .fl-more{width:100%;color:var(--soft);padding-block:0}
#focus-layout .fl-find{display:flex;align-items:center;gap:9px;background:color-mix(in srgb,currentColor 8%,transparent);border-radius:14px;padding:0 12px;margin:4px 0}
#focus-layout .fl-find input{flex:1;min-width:0;height:44px;background:none;border:0;outline:0;color:inherit;font:inherit;font-size:1rem}
#focus-layout .fl-find:focus-within{outline:2px solid var(--ring,currentColor);outline-offset:-2px}
#focus-layout .fl-new{flex:none;min-height:46px;margin-top:8px;padding:0 13px;font-weight:500;background:color-mix(in srgb,currentColor 9%,transparent);border-radius:14px}
#focus-layout section button:disabled{opacity:.55;cursor:default}
#focus-layout svg{flex:none}
#focus-layout .fl-rows p{font-size:13px;padding:10px;color:color-mix(in srgb,currentColor 74%,transparent)}
#focus-layout button:focus-visible{outline:2px solid currentColor;outline-offset:-2px}
#focus-layout [aria-label="More actions"] svg{stroke-width:3}
#focus-layout .fl-tools{position:fixed;inset:50% auto auto var(--fl-popup,82px);margin:0;padding:5px;max-height:45dvh;overflow:auto;border:1px solid var(--border);border-radius:18px;background:var(--popover);color:var(--popover-foreground);box-shadow:0 6px 22px #0002}
#focus-layout .fl-tools button{width:144px;min-height:44px;justify-content:flex-start;padding-inline:14px}
#focus-layout .fl-tools button:is(:hover,:focus-visible){background:var(--accent);color:var(--accent-foreground)}
#focus-layout [data-bot][aria-expanded=true]{background:color-mix(in srgb,currentColor 14%,transparent)}
#focus-layout button:active{background-color:color-mix(in srgb,currentColor 18%,transparent)}
@media(prefers-reduced-motion:no-preference){
 @keyframes fl-turn{to{transform:rotate(360deg)}}
 #focus-layout[data-fl-motion=full] .fl-ring{animation:fl-turn 1.4s linear infinite}
 @keyframes fl-reveal{from{opacity:0}to{opacity:1}}
 #focus-layout[data-fl-motion=full] [data-fold] svg{transition:transform 180ms ease-out}
 #focus-layout[data-fl-motion=full] section{animation:fl-reveal 135ms ease-out}
 #focus-layout[data-fl-motion=full] .fl-rows{animation:fl-reveal 115ms ease-out}
 #focus-layout[data-fl-motion=full] button,[data-fl-motion=full] [data-focus-switch]{transition:background-color 110ms ease-out,box-shadow 110ms ease-out}
}
@media(max-width:767px){
 #focus-layout[data-fl-motion=full] nav{transition:opacity 90ms ease-out}
 #focus-layout nav[data-fl-sliding]{opacity:0;pointer-events:none}
 [data-fl-mode] > [data-sidebar=panel][data-sidebar-state]{
   --fl-rest:0px;
   clip-path:inset(0 max(0px,100% - var(--fl-offset,var(--fl-rest))) 0 0)!important;
   transition:clip-path 220ms cubic-bezier(.32,.72,0,1)
 }
 [data-fl-mode] > [data-sidebar=panel][data-state=open]{--fl-rest:100%}
 [data-fl-return=closed]{--fl-back:0px}
 [data-fl-return=open]{--fl-back:var(--sidebar-width-mobile)}
 [data-fl-return] > :is([data-sidebar=inset],[data-sidebar-mobile-backdrop]){translate:var(--fl-back)!important}
 [data-fl-return] > [data-sidebar=panel]{--fl-offset:var(--fl-back)}
 [data-fl-drag] > [data-sidebar=panel],
 [data-fl-motion=off] :is([data-sidebar=inset],[data-sidebar=panel],[data-sidebar-mobile-backdrop]){transition:none!important}
}
@media(min-width:768px){
 [data-fl-mode=dock] [data-fl-folding] > [data-sidebar=sidebar]{interactivity:inert}
 /* Keep the original 44px controls, with just 2px on each side in BB's frame. */
 body:has([data-app-shell][data-framed]){--fl-rail:48px}
 body:has([data-app-shell][data-framed]) #focus-layout nav{padding-inline:2px}
 /* The fixed dock lives under body, outside BB's padded shell. */
 body:has([data-framed][data-fl-mode]) #focus-layout,
 [data-framed][data-fl-mode]{
   --fl-edge:var(--bb-frame-window-lip,8px);
   --fl-popup:calc(var(--fl-edge) + var(--fl-rail) + var(--fl-edge))
 }
 [data-framed][data-fl-mode=dock]{--fl-space:var(--fl-popup)}
 [data-fl-folding]::after{content:"";position:absolute;inset:0;z-index:100;pointer-events:var(--fl-shield,auto)}
 [data-fl-mode=dock] [data-fl-folding]::after{pointer-events:auto}
 [data-fl-mode] [data-sidebar=gap]{width:0!important;transition:none!important}
 [data-fl-mode=dock] [data-sidebar=panel]:not([data-fl-folding]){visibility:hidden!important;pointer-events:none!important;opacity:0}
 [data-fl-mode=dock] [data-sidebar=panel]:not([data-fl-folding]) *{visibility:hidden!important}
 [data-fl-mode] [data-sidebar=inset]{margin-top:0!important;margin-right:0!important;margin-bottom:0!important;margin-left:var(--fl-space,84px);transition:none!important}
 [data-fl-mode]:not(:has([data-fl-folding])) [data-sidebar=inset]{margin-left:var(--fl-space,84px)!important}
 [data-fl-mode] [data-sidebar=panel]{
   transition:none!important;
   left:var(--fl-edge,14px)!important;top:2.5dvh!important;bottom:auto!important;
   width:clamp(284px,calc(24vw - 28px),340px)!important;height:95dvh!important;
   overflow:hidden;border-radius:28px;box-shadow:inset 0 0 0 1px var(--sidebar-border,var(--border)),0 14px 36px rgb(0 0 0 / 20%)
 }
 [data-framed][data-fl-mode] [data-sidebar=panel]{
   top:max(2.5dvh,var(--bb-window-frame-top,44px))!important;
   height:calc(100dvh - max(2.5dvh,var(--bb-window-frame-top,44px)) - var(--fl-edge))!important
 }
 [data-fl-mode] [data-testid=app-sidebar-trigger-overlay]{translate:var(--fl-edge,14px) 2.5dvh}
 [data-fl-mode] [data-sidebar=collapsible-body]>div:has(>[data-testid=app-sidebar-body]){width:100%!important}
 [data-fl-mode=expanded]{--fl-space:calc(var(--fl-edge,14px) + clamp(284px,24vw - 28px,340px) + var(--fl-edge,8px))}
 body:has(#focus-bot-threads[data-pinned]:not([hidden])) [data-fl-mode=dock]{--fl-space:calc(var(--fl-popup,82px) + var(--fl-edge,7px) + clamp(284px,27vw,343px))}
}
@media(min-width:768px) and (max-height:415px){
 #focus-layout nav{top:calc(48px + 2.5dvh);transform:none;gap:1px;padding-block:4px;max-height:calc(97.5dvh - 56px);max-height:calc(round(down,97.5dvh - 166px,37px) + 110px);overflow:auto;scrollbar-width:none}
 #focus-layout nav button{height:34px}
 #focus-layout .fl-bots{min-height:34px}
}
[data-sidebar-collapse-slot] > [data-focus-switch]{
 position:relative;flex:none;width:36px;height:36px;padding:0;border-radius:50%;background:transparent
}
[data-sidebar-collapse-slot] > [data-focus-switch]::before{
 content:"";position:absolute;width:36px;height:36px;border-radius:50%;
 background:color-mix(in srgb,currentColor 5%,transparent);
 box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 9%,transparent)
}
[data-sidebar-collapse-slot] > [data-focus-switch] svg{position:relative}
[data-sidebar-collapse-slot] > [data-focus-switch]:hover::before{background:color-mix(in srgb,currentColor 11%,transparent)}
[data-sidebar-collapse-slot] > [data-focus-switch]:focus-visible{outline:2px solid currentColor;outline-offset:-2px}
@media(max-width:767px),(any-pointer:coarse){
 [data-sidebar-collapse-slot] > [data-focus-switch]{width:44px;height:44px}
}
@media(max-width:767px){
 [data-fl-mode] [data-sidebar=inset]{height:calc(100dvh - 72px - env(safe-area-inset-bottom))!important}
 /* The height above already leaves out the safe area. Stop BB padding for it again. */
 [data-fl-mode] [data-app-content-shell]{--bb-content-bottom-inset:0px}
 body:has([data-fl-mode=dock]) [data-running-widget-dock]{
   bottom:max(var(--hotz-widget-phone-bottom,176px),calc(84px + env(safe-area-inset-bottom)))
 }
 body:has(#focus-bot-threads:not([hidden])) [data-running-widget-root]{visibility:hidden}
 /* The phone chat inset stacks at 30 even with the drawer closed. */
 #focus-layout nav,#focus-layout section{z-index:31}
 #focus-layout .fl-tools{inset:auto 10px calc(70px + env(safe-area-inset-bottom)) auto}
 #focus-layout nav{left:50%;top:auto;bottom:calc(7px + env(safe-area-inset-bottom));transform:translateX(-50%);flex-direction:row;padding:6px;width:max-content;max-width:calc(100vw - 16px);box-sizing:border-box}
 #focus-layout .fl-bots{flex-direction:row;min-width:0;flex:0 1 auto;scroll-snap-type:x mandatory;max-width:calc(round(down,100vw - 169px,47px) - 3px);min-width:44px}
 #focus-layout .fl-bots button{scroll-snap-align:start}
 @media(max-width:305px){#focus-layout nav{gap:0}#focus-layout nav button{width:36px}}
 #focus-layout nav{max-height:56px}
 #focus-layout section{height:min(600px,75dvh);left:8px;top:auto;bottom:calc(72px + env(safe-area-inset-bottom));transform:none;width:calc(100vw - 16px);max-height:min(75dvh,calc(100dvh - 100px - env(safe-area-inset-bottom)))}
 [data-focus-switch]{min-height:44px}
 body:has([role=dialog][data-state=open]) #focus-layout nav,
 body:has([role=dialog][data-state=open]) #focus-layout section{visibility:hidden}
}
/* On phones the closed running-bots tab sits beside the dock, in the strip pages already leave free.
   The open panel keeps its own place above the message box. */
@media(max-width:640px),(max-width:767px) and (pointer:coarse){
 body:has([data-fl-mode=dock]) [data-running-widget-state=closed] [data-running-widget-dock]{bottom:calc(7px + env(safe-area-inset-bottom))}
 body:has([data-fl-mode=dock]) [data-running-widget-state=closed] [data-running-widget-handle]{height:56px;box-sizing:border-box}
 body:has([data-fl-mode=dock]) [data-running-widget-state=closed] [data-running-widget-handle] svg{rotate:90deg}
 body:has([role=dialog][data-state=open],#focus-layout nav[data-fl-sliding]) [data-running-widget-state=closed]{visibility:hidden}
 body:has([data-running-widget-handle]) #focus-layout nav{
   --fl-tab:calc(44px + max(10px,env(safe-area-inset-right)));
   left:calc((100vw - var(--fl-tab))/2);max-width:calc(100vw - var(--fl-tab) - 12px)
 }
}
@supports (backdrop-filter:blur(1px)){
 @media (prefers-reduced-transparency:no-preference) and (forced-colors:none){
  html:where(:has(> head > style[data-hotz-glass-v1~="sidebar"]):not(:has(> head > meta[name="hotz-glass-host"][content="0"]))) [data-sidebar-collapse-slot] > [data-focus-switch]::before{
    backdrop-filter:blur(var(--hotz-blur,18px)) saturate(var(--hotz-saturation,120%))
  }
  html:where(:has(> head > style[data-hotz-glass-v1~="sidebar"]):not(:has(> head > meta[name="hotz-glass-host"][content="0"]))) [data-fl-controls]{
    background:color-mix(in oklab,var(--sidebar,var(--background)) 80%,transparent);
    backdrop-filter:blur(var(--hotz-blur,18px)) saturate(var(--hotz-saturation,120%))
  }
  html:where(:has(> head > style[data-hotz-glass-v1~="sidebar"]):not(:has(> head > meta[name="hotz-glass-host"][content="0"])):not(:has([data-app-shell] > [data-wallpaper-art]))) [data-fl-controls]{
    background:
      linear-gradient(var(--hotz-glass-tint,transparent),var(--hotz-glass-tint,transparent)),
      color-mix(in oklab,var(--sidebar,var(--background)) 80%,transparent)
  }
  html:where(:has(> head > style[data-hotz-glass-v1~="sidebar"]):not(:has(> head > meta[name="hotz-glass-host"][content="0"])):not(:has([data-app-shell] > [data-wallpaper-art]))) #focus-layout :is(nav,section){
    backdrop-filter:blur(var(--hotz-blur,18px)) saturate(var(--hotz-saturation,125%));
    background:
      linear-gradient(var(--hotz-glass-tint,transparent),var(--hotz-glass-tint,transparent)),
      linear-gradient(155deg,color-mix(in srgb,#fff calc(var(--hotz-glint,1) * 6%),transparent),transparent 58%),
      color-mix(in oklab,var(--sidebar,var(--background)) 78%,transparent);
    box-shadow:var(--hotz-rim,inset 0 0 0 1px color-mix(in oklab,var(--sidebar-foreground,var(--foreground)) 12%,transparent),inset 0 1px 0 color-mix(in srgb,#fff calc(var(--hotz-glint,1) * 14%),transparent),0 12px 32px rgb(0 0 0 / 20%))
  }
  html:where(:has(> head > style[data-hotz-glass-v1~="sidebar"]):not(:has(> head > meta[name="hotz-glass-host"][content="0"])):not(:has([data-app-shell] > [data-wallpaper-art]))) #focus-layout section{
    backdrop-filter:blur(var(--hotz-blur,20px)) saturate(var(--hotz-saturation,120%));
    background:
      linear-gradient(var(--hotz-glass-tint,transparent),var(--hotz-glass-tint,transparent)),
      linear-gradient(155deg,color-mix(in srgb,#fff calc(var(--hotz-glint,1) * 5%),transparent),transparent 55%),
      color-mix(in oklab,var(--sidebar,var(--background)) 86%,transparent);
    box-shadow:var(--hotz-rim,inset 0 0 0 1px color-mix(in oklab,var(--sidebar-foreground,var(--foreground)) 12%,transparent),inset 0 1px 0 color-mix(in srgb,#fff calc(var(--hotz-glint,1) * 12%),transparent),0 16px 40px rgb(0 0 0 / 22%))
  }
  @media(min-width:768px){
   html:where(:has(> head > style[data-hotz-glass-v1~="sidebar"]):not(:has(> head > meta[name="hotz-glass-host"][content="0"]))) [data-fl-mode] [data-sidebar=panel]{
     box-shadow:var(--hotz-rim,inset 0 0 0 1px color-mix(in oklab,var(--sidebar-foreground,var(--foreground)) 12%,transparent),inset 0 1px 0 color-mix(in srgb,#fff calc(var(--hotz-glint,1) * 14%),transparent),0 16px 40px rgb(0 0 0 / 24%))
   }
  }
 }
}
@media(forced-colors:active){
 [data-sidebar-collapse-slot] > [data-focus-switch]::before{box-shadow:none;outline:1px solid ButtonText;outline-offset:-1px}
 [data-sidebar-collapse-slot] > [data-focus-switch]:focus-visible{outline-color:Highlight}
 #focus-layout,#focus-layout nav,#focus-layout section,[data-fl-controls]{background:Canvas;color:CanvasText;backdrop-filter:none;box-shadow:none}
 #focus-layout nav,#focus-layout section,[data-fl-controls],[data-fl-mode] [data-sidebar=panel]{outline:1px solid CanvasText}
 #focus-layout .fl-rows p{color:CanvasText}
 #focus-layout .fl-card,#focus-layout .fl-dot:not(.fl-ring),#focus-layout .fl-answer,#focus-layout .fl-new{outline:1px solid CanvasText;outline-offset:-1px}
 #focus-layout .fl-ring{border-color:CanvasText;border-left-color:transparent;forced-color-adjust:none}
 #focus-layout .fl-bar [aria-pressed=true]{outline:2px solid Highlight;outline-offset:-2px}
 #focus-layout button:is(:hover,:focus-visible,[aria-current=page],[aria-expanded=true]),[data-focus-switch]:hover{background:Highlight;color:HighlightText}
 #focus-layout button:focus-visible,#focus-layout .fl-bots button[aria-current=page]{outline:2px solid Highlight;outline-offset:-2px}
}
`
