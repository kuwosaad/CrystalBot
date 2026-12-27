import { useEffect, useRef, useState, type DragEvent } from "react";

export const WALLPAPER_DROP_ERRORS = {
  multiple: "Drop one photo at a time.",
  nonFile: "Drop a photo file from your device.",
};

type Options = {
  onFile: (file: File) => void;
  onError: (message: string) => void;
  disabled?: boolean;
};

function capture(event: DragEvent) {
  event.preventDefault();
  event.stopPropagation();
  return event.dataTransfer;
}

export function useWallpaperDrop({ onFile, onError, disabled }: Options) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  function reset() {
    depth.current = 0;
    setDragging(false);
  }
  useEffect(() => {
    if (disabled) reset();
    if (!dragging) return;
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    return () => {
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
    };
  }, [disabled, dragging]);

  return { dragging, props: {
    "data-wallpaper-dragging": dragging ? "" : undefined,
    onDragEnter(event: DragEvent) {
      const data = capture(event);
      if (disabled || !data.types?.includes("Files")) return;
      depth.current++;
      setDragging(true);
    },
    onDragOver(event: DragEvent) {
      const data = capture(event);
      data.dropEffect = !disabled && data.types?.includes("Files") ? "copy" : "none";
    },
    onDragLeave(event: DragEvent) {
      event.stopPropagation();
      const next = event.relatedTarget;
      if (--depth.current <= 0 || (next instanceof Node && !event.currentTarget.contains(next))) reset();
    },
    onDrop(event: DragEvent) {
      const data = capture(event);
      reset();
      if (disabled) return;
      const files = data.files;
      if (files?.length > 1) return onError(WALLPAPER_DROP_ERRORS.multiple);
      if (!files?.length || data.items?.[0]?.webkitGetAsEntry?.()?.isDirectory) return onError(WALLPAPER_DROP_ERRORS.nonFile);
      onFile(files[0]);
    },
  }};
}

export const wallpaperDropStyles = `
[data-wallpaper-editor][data-wallpaper-dragging] { border-color:var(--wallpaper-accent,#e5d49d); box-shadow:0 22px 90px #0008,0 0 0 2px var(--wallpaper-accent,#e5d49d); }
[data-wallpaper-drop-overlay] { position:absolute; inset:12px; z-index:4; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; padding:20px; border:2px dashed var(--wallpaper-accent,#e5d49d); border-radius:20px; background:color-mix(in srgb,var(--wallpaper-surface-strong,#101c19) 84%,transparent); color:var(--wallpaper-text,#f5f7f5); text-align:center; pointer-events:none; }
[data-wallpaper-drop-overlay] strong { font-size:16px; font-weight:600; color:var(--wallpaper-accent,#e5d49d); }
[data-wallpaper-drop-overlay] span { font-size:13px; color:var(--wallpaper-text-muted,#cbd4ce); }
@media (forced-colors:active) { [data-wallpaper-editor][data-wallpaper-dragging] { outline:2px solid Highlight; } [data-wallpaper-drop-overlay] { background:Canvas; color:CanvasText; border-color:Highlight; } }
`;
