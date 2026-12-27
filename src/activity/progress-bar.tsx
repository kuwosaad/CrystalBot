import { useLayoutEffect, useRef, useState } from "react";
import { useMotionLevel } from "../appearance/motion";
import { progressLabel, progressPercent, type RunProgress } from "./running-progress-contract";
import { useStyleSheet } from "../interface/ui-shared";

const PROGRESS_BAR_STYLE_ID = "hotz-agent-progress-bar-css";

const PROGRESS_BAR_CSS = `
[data-agent-progress-track] {
  position: relative;
  overflow: hidden;
  height: 5px;
  border-radius: 9999px;
  background: color-mix(in oklab, var(--foreground) 12%, transparent);
}
[data-agent-progress-fill] {
  position: absolute;
  inset-block: 0;
  left: 0;
  border-radius: 9999px;
  background: var(--hotz-progress-accent);
  box-shadow: inset 0 0.5px 0 rgba(255, 255, 255, 0.28);
}
[data-agent-progress-fill="determinate"][data-moving="true"] {
  transition: width 320ms cubic-bezier(0.2, 0, 0, 1);
}
[data-agent-progress-fill="indeterminate"] {
  width: 38%;
  left: 31%;
  opacity: 0.72;
}
@media (prefers-reduced-motion: no-preference) {
  [data-agent-progress-fill="indeterminate"][data-moving="true"] {
    left: 0;
    width: 42%;
    opacity: 0.88;
    will-change: transform;
    animation: hotz-progress-sweep 1.85s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  }
}
@keyframes hotz-progress-sweep {
  0% { transform: translateX(-105%); }
  55% { transform: translateX(135%); }
  100% { transform: translateX(245%); }
}
[data-widget-progress] {
  flex: 1 1 auto;
  min-width: min-content;
  gap: 6px;
}
[data-widget-progress] [data-agent-progress-track] {
  height: 3px;
  min-width: 24px;
}
[data-agent-progress-track][data-segmented] {
  display: flex;
  gap: 3px;
  background: none;
}
[data-agent-progress-track][data-segmented] [data-step] {
  position: relative;
  overflow: hidden;
  flex: 1;
  border-radius: 3px;
  background: color-mix(in oklab, var(--foreground) 14%, transparent);
}
[data-agent-progress-track][data-segmented] [data-step="done"] {
  background: var(--hotz-progress-accent);
}
[data-widget-progress] [data-agent-progress-fill="indeterminate"] {
  background: linear-gradient(90deg, transparent, var(--hotz-progress-accent), transparent);
  box-shadow: none;
}
[data-widget-progress] [data-step="current"] [data-agent-progress-fill] {
  width: 80%;
  left: 10%;
}
@media (prefers-reduced-motion: no-preference) {
  [data-widget-progress] [data-step="current"] [data-agent-progress-fill][data-moving="true"] {
    left: 0;
    animation: hotz-step-glow 1.85s ease-in-out infinite alternate;
  }
}
@keyframes hotz-step-glow {
  from { transform: translateX(-30%); }
  to { transform: translateX(55%); }
}
@media (forced-colors: active) {
  [data-agent-progress-track] {
    background: Canvas;
    border: 1px solid CanvasText;
  }
  [data-widget-progress] [data-agent-progress-track] {
    height: 5px;
    border: none;
    outline: 1px solid CanvasText;
  }
  [data-agent-progress-track][data-segmented] [data-step] {
    border: 1px solid CanvasText;
  }
  [data-agent-progress-track][data-segmented] [data-step="done"],
  [data-widget-progress] [data-agent-progress-fill="indeterminate"],
  [data-agent-progress-fill] {
    forced-color-adjust: none;
    background: Highlight;
    box-shadow: none;
  }
}
`;

export interface AgentProgressBarProps {
  progress: RunProgress;
  /** Optional bot palette hex for a restrained accent tint; falls back to semantic foreground. */
  accentColor?: string | null;
  /** Accessible label for the progressbar (e.g. "Builder progress"). */
  ariaLabel: string;
  /** Show compact milestone count ("3/5") beside the bar when determinate. */
  showCount?: boolean;
  widget?: boolean;
  className?: string;
}

/**
 * Slim, rounded, smoked-glass-friendly progress bar shared across the right-edge
 * running-agents widget and active AgentResultCard surfaces.
 * Uses real milestone counts for determinate mode and a gentle sweep for indeterminate.
 */
export function AgentProgressBar({
  progress,
  accentColor,
  ariaLabel,
  showCount = false,
  widget = false,
  className = "",
}: AgentProgressBarProps) {
  const motion = useMotionLevel();
  useStyleSheet(PROGRESS_BAR_STYLE_ID, PROGRESS_BAR_CSS, true);

  const moving = motion === "full";
  const pct = progressPercent(progress);
  const countText = progressLabel(progress);
  const isDeterminate = progress.kind === "determinate" && pct !== null;

  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(48);
  useLayoutEffect(() => {
    if (!widget || !isDeterminate || !track.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(track.current);
    return () => observer.disconnect();
  }, [widget, isDeterminate]);

  // Keep at least 6px per segment plus a 3px gap. Never allocate a list for a dense plan.
  const segmented = widget && isDeterminate && progress.total * 9 - 3 <= width;
  const completed = isDeterminate ? Math.max(0, Math.min(progress.total, progress.completed)) : 0;

  // Restrained accent: softly blend bot colour with semantic foreground so it stays calm in light & dark.
  const accentVar = accentColor
    ? `color-mix(in oklab, ${accentColor} 68%, var(--foreground))`
    : "color-mix(in oklab, var(--foreground) 72%, transparent)";

  const glow = <span aria-hidden="true" data-agent-progress-fill="indeterminate" data-moving={moving} />;

  return (
    <div data-widget-progress={widget ? "" : undefined} className={`flex items-center gap-2 ${className}`.trim()} data-agent-progress={progress.kind}>
      <div
        ref={track}
        data-segmented={segmented ? "" : undefined}
        style={{ ["--hotz-progress-accent" as string]: accentVar }}
        role="progressbar"
        aria-label={ariaLabel}
        aria-valuemin={isDeterminate ? 0 : undefined}
        aria-valuemax={isDeterminate ? progress.total : undefined}
        aria-valuenow={isDeterminate ? completed : undefined}
        aria-valuetext={isDeterminate ? `${countText} (${pct}%)` : "Working"}
        data-agent-progress-track=""
        className="min-w-0 flex-1"
      >
        {segmented ? Array.from({ length: progress.total }, (_, index) => (
          <span key={index} aria-hidden="true" data-step={index < completed ? "done" : index === completed ? "current" : "pending"}>
            {index === completed && glow}
          </span>
        )) : isDeterminate ? (
          <span
            aria-hidden="true"
            data-agent-progress-fill="determinate"
            data-moving={moving}
            style={{ width: widget ? `${completed / progress.total * 100}%` : `${Math.max(pct > 0 ? 6 : 0, pct)}%` }}
          />
        ) : glow}
      </div>
      {showCount && isDeterminate && countText && (
        <span
          data-agent-progress-count=""
          className="shrink-0 text-[11px] leading-none tabular-nums text-muted-foreground"
        >
          {widget ? `${completed} of ${progress.total}` : countText}
        </span>
      )}
    </div>
  );
}
