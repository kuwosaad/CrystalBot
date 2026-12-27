import { useMotionLevel } from "../appearance/motion";
import { useId } from "react";

/** Default Chief only. Saved character art and custom bot looks use AgentAvatar. */
export function PearlChief({ size = 88, mood = "idle" }: { size?: number; mood?: string }) {
  const id = useId().replace(/:/g, "");
  const motion = useMotionLevel();
  const happy = mood === "result";
  return <span className="hotz-pearl" style={{ width: size, height: size }} data-pearl-mood={mood} role="img" aria-label={`Chief, ${mood === "running" ? "working" : mood === "needsYou" ? "needs you" : happy ? "new result" : "ready"}`}>
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true">
      <defs>
        <radialGradient id={`${id}-shell`} cx="27%" cy="20%" r="90%"><stop stopColor="#fffef7"/><stop offset=".33" stopColor="#fffaf0"/><stop offset=".67" stopColor="#cbd5eb"/><stop offset=".85" stopColor="#bcafb6"/><stop offset="1" stopColor="#aeb7d6"/></radialGradient>
        <radialGradient id={`${id}-shine`} cx="20%" cy="18%" r="80%"><stop stopColor="#fff" stopOpacity=".85"/><stop offset=".5" stopColor="#fff" stopOpacity="0"/><stop offset="1" stopColor="#fff" stopOpacity=".25"/></radialGradient>
        <linearGradient id={`${id}-eye`} x2=".7" y2="1"><stop stopColor="#171421"/><stop offset=".75" stopColor="#090812"/><stop offset="1" stopColor="#666579"/></linearGradient>
      </defs>
      <circle cx="50" cy="50" r="48" fill={`url(#${id}-shell)`} stroke="#ffffffa3" strokeWidth="1.3"/>
      <circle cx="50" cy="50" r="46.5" fill={`url(#${id}-shine)`}/>
      <g className="hotz-pearl-eyes" style={motion !== "full" ? { animation: "none" } : undefined}>
        {happy ? <g fill="none" stroke="#171421" strokeWidth="4.5" strokeLinecap="round"><path d="M33 58q5-11 10 0"/><path d="M58 58q5-11 10 0"/></g> : <>{[33, 59].map((x) => <g key={x}><rect x={x} y={mood === "needsYou" ? 42 : 45} width="12" height={mood === "needsYou" ? 25 : 22} rx="6" fill={`url(#${id}-eye)`}/><ellipse cx={x + 4} cy={mood === "needsYou" ? 47 : 50} rx="2.5" ry="2.8" fill="#fff"/><circle cx={x + 8} cy="63" r="1.4" fill="#b5bbdf" opacity=".65"/></g>)}</>}
      </g>
    </svg>
  </span>;
}

export const HOTZ_TRIAL_CSS = `
[data-hotz-trial=on]{--hotz-surface:color-mix(in oklab,var(--foreground) 6%,var(--background));--hotz-field:color-mix(in oklab,var(--foreground) 8%,var(--background));--hotz-raised:color-mix(in oklab,var(--foreground) 11%,var(--background))}
[data-hotz-trial=on] [data-chief-view]{background:radial-gradient(ellipse 380px 230px at 50% 100px,color-mix(in oklab,var(--foreground) 5%,transparent),transparent),var(--background)}
[data-hotz-trial=on] .hotz-pearl{display:inline-block;position:relative;isolation:isolate;flex:none;vertical-align:middle}
[data-hotz-trial=on] .hotz-pearl:before,[data-hotz-trial=on] .hotz-pearl:after{content:"";position:absolute;z-index:-1;border-radius:50%;pointer-events:none}
[data-hotz-trial=on] .hotz-pearl:before{inset:4%;box-shadow:0 0 60px color-mix(in oklab,var(--foreground) 16%,transparent),0 0 28px color-mix(in oklab,var(--foreground) 13%,transparent)}
[data-hotz-trial=on] .hotz-pearl:after{width:168%;left:-34%;bottom:-15%;height:16%;filter:blur(4px);background:radial-gradient(ellipse,color-mix(in oklab,var(--foreground) 55%,transparent),color-mix(in oklab,var(--muted-foreground) 24%,transparent) 40%,transparent 69%)}
[data-hotz-trial=on] .hotz-pearl-eyes{transform-origin:50% 56%;animation:hotz-pearl-blink 7s infinite}
@keyframes hotz-pearl-blink{0%,42%,45%,100%{transform:scaleY(1)}43.5%{transform:scaleY(.12)}}
[data-hotz-trial=on] .hotz-identity{display:flex;flex-direction:column;align-items:center;padding:30px 20px 22px;text-align:center;position:relative;flex:none}
[data-hotz-trial=on] .hotz-classic-return{position:absolute;right:18px;top:8px;min-height:44px;padding:0 12px;color:var(--muted-foreground);font-size:12px;border-radius:999px!important}[data-hotz-trial=on] .hotz-classic-return:hover{background:var(--accent)}
[data-hotz-trial=on] .hotz-identity h1{font-size:25px;font-weight:610;letter-spacing:-.7px;line-height:1.2;margin-top:22px;color:var(--foreground)}
[data-hotz-trial=on] .hotz-identity>button{border-radius:50%;outline-offset:8px;cursor:pointer}
[data-hotz-trial=on] .hotz-identity>button:focus-visible{outline:2px solid var(--ring)}
[data-hotz-trial=on] .hotz-workline{max-width:712px;margin:0 auto 14px;padding:0 22px;font-size:13px;color:var(--muted-foreground)}
[data-hotz-trial=on] .hotz-workline [data-parent-board] button[title]{white-space:normal;overflow-wrap:anywhere}
[data-hotz-trial=on] .hotz-workline>summary{display:flex;align-items:center;gap:10px;cursor:pointer;list-style:none;min-height:44px;border-radius:8px}
[data-hotz-trial=on] .hotz-workline>summary::-webkit-details-marker{display:none}
[data-hotz-trial=on] .hotz-workline>summary:after{content:"›";font-size:22px;margin-left:2px}
[data-hotz-trial=on] .hotz-workline[open]>summary:after{transform:rotate(90deg)}
[data-hotz-trial=on] .hotz-workline>summary:focus-visible{outline:2px solid var(--ring);outline-offset:3px}
[data-hotz-trial=on] .hotz-work-dots{display:flex;gap:3px}[data-hotz-trial=on] .hotz-work-dots i{width:5px;height:5px;border-radius:50%;background:var(--foreground)}[data-hotz-trial=on] .hotz-work-dots i:nth-child(2){background:var(--muted-foreground)}[data-hotz-trial=on] .hotz-work-dots i:last-child{background:var(--primary)}
[data-hotz-trial=on] [data-simple-tools]{padding:12px 16px 4px}
[data-hotz-trial=on] [data-simple-tools]>div:first-child{height:44px;border-radius:14px;background:var(--hotz-field);padding-left:13px}
[data-hotz-trial=on] [data-simple-tools] input{font-size:14px}
[data-hotz-trial=on] [data-simple-roster]{padding:4px 16px 20px}
[data-hotz-trial=on] [data-agent=Chief]{padding:4px 0 12px;align-items:stretch}
[data-hotz-trial=on] [data-agent=Chief]>div>a{height:58px;flex-direction:row;justify-content:flex-start;gap:14px;padding:6px 8px 6px 12px;border-radius:17px}
[data-hotz-trial=on] [data-agent=Chief]>div>a>span:last-child{font-size:17px;margin-top:0}
[data-hotz-trial=on] [data-agent=Chief]>div>a>span:first-child>span:first-child{width:38px!important;height:38px!important}
[data-hotz-trial=on] [data-agent=Chief] .hotz-pearl svg{width:38px;height:38px}
[data-hotz-trial=on] [data-bots-label]{padding:0 0 4px 12px;color:var(--muted-foreground);font-size:13px;font-weight:520}
[data-hotz-trial=on] [data-simple-roster]>ul>li{opacity:1}
@media(max-width:767px),(any-pointer:coarse){
  [data-hotz-trial=on] [data-simple-roster]{padding-inline:8px}
  [data-hotz-trial=on] li[data-agent]>div:has(>a){gap:0}
  [data-hotz-trial=on] [data-simple-roster] li[data-agent]>div>a{gap:6px;padding-inline:4px 0}
}
[data-hotz-trial=on] [data-simple-roster]>ul>li a{min-height:48px;border-radius:13px;gap:14px}
[data-hotz-trial=on] [data-simple-roster]>ul>li a>span:nth-child(2){font-size:15px;font-weight:480}
[data-hotz-trial=on] [data-thread-window] [data-timeline-row-id*=":assistant:"]>[data-message-column]>[data-sidebar-swipe-selectable]{background:transparent!important;border:0!important;padding:0!important;max-width:100%;box-shadow:none}
[data-hotz-trial=on] [data-thread-window] [data-timeline-row-id*=":user-seed:"]>[data-message-column] [class~="group/message"]>div>div:first-child{background:linear-gradient(135deg,var(--hotz-raised),var(--hotz-field))!important;border-radius:23px 23px 6px 23px!important;border:0!important;padding:13px 17px!important}
[data-hotz-trial=on] [data-thread-window] [data-markdown-preview]{font-size:17px;line-height:1.55;letter-spacing:-.2px}
[data-hotz-trial=on] [data-app-composer]{border-radius:28px;background:transparent}
[data-hotz-trial=on] [data-app-composer]>div:has([contenteditable=true]){border-radius:28px;background:linear-gradient(170deg,var(--hotz-field),var(--hotz-surface));border-color:var(--border)}
[data-hotz-trial=on] [data-app-composer] [contenteditable=true]{min-height:32px!important}
[data-hotz-trial=on] [data-result-card],[data-hotz-trial=on] [data-manual-decision],[data-hotz-trial=on] [data-decision-request]{border-radius:20px}
[data-hotz-trial=on] [data-agent-peek]{background:radial-gradient(ellipse 320px 240px at 50% 140px,color-mix(in oklab,var(--foreground) 5%,transparent),transparent),var(--background)}
[data-hotz-trial=on] [data-agent-peek]>div{display:flex;flex-direction:column}
[data-hotz-trial=on] [data-hotz-history]{order:2;background:var(--hotz-surface);border-radius:20px;margin-top:16px;padding:4px 12px 10px}
[data-hotz-trial=on] [data-bot-settings]{order:1}
[data-hotz-trial=on] [data-peek-hero]{padding-top:24px;padding-bottom:10px}
[data-hotz-trial=on] [data-peek-hero]>p{font-size:13px}
[data-hotz-trial=on] [data-peek-hero]>div:last-child{width:100%}
[data-hotz-trial=on] [data-peek-hero] [data-main-chat]{order:-1;background:linear-gradient(120deg,var(--foreground),color-mix(in oklab,var(--foreground) 93%,var(--background)));color:var(--background)}
[data-hotz-trial=on] [data-peek-hero] [data-main-chat],[data-hotz-trial=on] [data-peek-hero] [data-new-chat]{flex:1;justify-content:center;min-height:46px;font-size:15px}
[data-hotz-trial=on] [data-bot-settings]{border:0;background:var(--hotz-surface);border-radius:20px;padding:8px 14px 18px}
[data-hotz-trial=on] [data-bot-settings]>summary{font-size:16px;min-height:44px;padding:10px 8px}
[data-hotz-trial=on] [data-bot-settings]>details>summary{min-height:54px;display:flex;align-items:center;gap:14px;font-size:16px;cursor:pointer;border-radius:12px;padding:10px 8px;list-style:none}
[data-hotz-trial=on] [data-bot-settings]>details>summary:after{content:"›";margin-left:auto;color:var(--muted-foreground);font-size:24px}
[data-hotz-trial=on] [data-bot-settings]>details[open]>summary:after{transform:rotate(90deg)}
[data-hotz-trial=on] [data-bot-settings]>details>summary::-webkit-details-marker{display:none}
[data-hotz-trial=on] [data-bot-settings]>details+details{border-top:1px solid var(--border)}
[data-hotz-trial=on] [data-hotz-new-bot]{background:radial-gradient(ellipse 280px 240px at 50% 170px,color-mix(in oklab,var(--foreground) 6%,transparent),transparent),var(--background);border-radius:24px}
[data-hotz-trial=on] [data-hotz-new-bot] [data-new-bot-hero]{display:flex;flex-direction:column;align-items:center;margin:22px 0 30px;gap:12px}
[data-hotz-trial=on] [data-hotz-new-bot] input,[data-hotz-trial=on] [data-hotz-new-bot] textarea,[data-hotz-trial=on] [data-hotz-new-bot] select{background:var(--hotz-surface);border-radius:16px;padding:13px 16px;font-size:16px}
[data-hotz-trial=on] [data-hotz-new-bot] form>div:last-child{margin-top:24px}
[data-hotz-trial=on] [data-hotz-new-bot] button[type=submit]{width:100%;min-height:52px;background:linear-gradient(120deg,var(--foreground),color-mix(in oklab,var(--foreground) 93%,var(--background)));color:var(--background);font-size:17px}
@media(min-width:900px){[data-hotz-trial=on] .hotz-identity{padding-top:40px;padding-bottom:32px}[data-hotz-trial=on] .hotz-identity h1{font-size:26px}[data-hotz-trial=on] .hotz-workline{padding-inline:0}}
@media(max-width:640px){[data-hotz-trial=on] .hotz-identity{padding-top:20px;padding-bottom:18px}[data-hotz-trial=on] .hotz-identity h1{font-size:23px;margin-top:20px}[data-hotz-trial=on] [data-hotz-new-bot]{min-height:90dvh;max-height:96dvh;border-radius:24px 24px 0 0}}
@media(prefers-reduced-motion:reduce){[data-hotz-trial=on] .hotz-pearl-eyes{animation:none}}
`;
