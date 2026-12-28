import { useWallpaperDrop, wallpaperDropStyles } from "./wallpaper-drop";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { glassTintCss, clearTint } from "./glass-tint";
import { useDialogModal } from "../interface/ui-shared";
import type { GlassTint, Wallpaper, WallpaperSnapshot } from "./wallpaper-contract";
import { measureWallpaperPhoto, prepareWallpaper } from "./wallpaper-photo";
import { watchWallpaperGlass } from "./wallpaper-glass";
import { wallpaperPalette } from "./wallpaper-palette";

export interface WallpaperEditorProps {
  name: string;
  initial: WallpaperSnapshot;
  onSave: (wallpaper: Wallpaper | null | undefined, scope: "bot" | "all", tint?: GlassTint) => Promise<void>;
  onClose: () => void;
}

// Solid (100) is stored as a missing value so wallpapers saved before this setting stay identical.
function withBoxOpacity(wallpaper: Wallpaper, value: number): Wallpaper {
  const { boxOpacity: _old, ...rest } = wallpaper;
  return value >= 100 ? rest : { ...rest, boxOpacity: Math.round(value) };
}

/** Drafts stay here until Done. The chat and its composer are never remounted. */
export function WallpaperEditor({ name, initial, onSave, onClose }: WallpaperEditorProps) {
  const [draft, setDraft] = useState<Wallpaper | null>(initial.wallpaper);
  const initialTint = initial.tint ?? clearTint;
  const [tint, setTint] = useState<GlassTint>(initialTint);
  const [tintTouched, setTintTouched] = useState(false);
  const [sharePhoto, setSharePhoto] = useState(false);
  const [scope, setScope] = useState<"bot" | "all">("bot");
  const [preparing, setPreparing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  const [imageFailed, setImageFailed] = useState(false);
  const [explicitClear, setExplicitClear] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const savingRef = useRef(false);
  const titleId = useId();
  const helpId = useId();
  const dimId = useId();
  const scopeId = useId();
  const boxesId = useId();
  const tintId = useId();
  const tintColorId = useId();
  const boxValue = draft?.boxOpacity ?? 100;

  useDialogModal(dialog, cancelButton, { restoreFocus: true, onCleanup: () => { generation.current++; } });

  useEffect(() => { setImageFailed(false); }, [draft?.image]);
  // Measure the draft photo like the chat does, so the sample reply shows the real text colour.
  const [middle, setMiddle] = useState<{ image: string; rgb: [number, number, number] } | null>(null);
  useEffect(() => {
    const image = draft?.image;
    if (!image) return;
    return measureWallpaperPhoto(image, (rgb) => setMiddle({ image, rgb }));
  }, [draft?.image]);

  useEffect(() => {
    if (preview.current && draft?.image && !imageFailed) return watchWallpaperGlass(preview.current, draft.image);
  }, [draft?.image, imageFailed]);

  function close() {
    if (savingRef.current) return;
    generation.current++;
    onClose();
  }

  async function choose(file: File | undefined) {
    if (!file || savingRef.current) return;
    const request = ++generation.current;
    setPreparing(true);
    setError("");
    try {
      const photo = await prepareWallpaper(file);
      if (generation.current !== request) return;
      setExplicitClear(false);
      setSharePhoto(false);
      setDraft((previous) => ({ ...photo, dim: previous?.dim ?? 35, matchColors: previous?.matchColors ?? true, ...(previous?.boxOpacity !== undefined && { boxOpacity: previous.boxOpacity }) }));
    } catch (cause) {
      if (generation.current === request) setError(cause instanceof Error ? cause.message : "This photo couldn't open. Try another JPEG, PNG or WebP photo.");
    } finally {
      if (generation.current === request) setPreparing(false);
    }
  }

  const photoModified = explicitClear || draft?.image !== initial.wallpaper?.image ||
    draft?.dim !== initial.wallpaper?.dim || draft?.matchColors !== initial.wallpaper?.matchColors ||
    draft?.boxOpacity !== initial.wallpaper?.boxOpacity;
  const tintChanged = (tintTouched && (scope === "all" || !initial.tint)) || tint.strength !== initialTint.strength || tint.color !== initialTint.color;
  // Tint-only edits never propagate or replace photos on another scope.
  const needsCopy = scope === "all" && draft && photoModified && !sharePhoto;
  const sendsPhoto = scope === "bot" ? photoModified : explicitClear || (sharePhoto && !!draft);
  const doneDisabled = !!needsCopy || preparing || saving || (sendsPhoto && imageFailed) || (scope === "all" && !sendsPhoto && !tintChanged);

  async function save() {
    if (savingRef.current || preparing || doneDisabled) return;
    if (!sendsPhoto && !tintChanged) { close(); return; }
    savingRef.current = true;
    setSaving(true);
    setError("");
    // A delayed acknowledgement still owns the save until it settles.
    const timer = setTimeout(() => setSlow(true), 5000);
    try {
      const nextWallpaper = sendsPhoto ? draft : undefined;
      if (tintChanged) {
        await onSave(nextWallpaper, scope, tint);
      } else {
        await onSave(nextWallpaper, scope);
      }
      generation.current++;
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The wallpaper couldn't save. Check your connection and try Done again.");
    } finally {
      clearTimeout(timer);
      setSlow(false);
      savingRef.current = false;
      setSaving(false);
    }
  }

  useEffect(() => {
    if (error) dialog.current?.querySelector("[data-wallpaper-error]")?.scrollIntoView?.({ block: "nearest" });
  }, [error]);

  const busy = preparing || saving;
  const drop = useWallpaperDrop({ onFile: choose, onError: setError, disabled: busy });
  const hasPhoto = Boolean(draft && !imageFailed);

  const palette = wallpaperPalette(draft?.seed, {
    mode: document.documentElement.classList.contains("dark") ? "dark" : "light",
    tintStrength: tint.strength,
    match: draft?.matchColors ?? true, dim: draft?.dim ?? 35, boxOpacity: draft?.boxOpacity, photo: middle && middle.image === draft?.image ? middle.rgb : undefined,
    reducedTransparency: typeof matchMedia === "function" && matchMedia("(prefers-reduced-transparency: reduce)").matches,
  });
  const scopeHelp = tintChanged && !sendsPhoto
    ? "Applies this glass tint to Chief and every bot. Photos stay as they are."
    : tintChanged && sendsPhoto
      ? "Replaces the wallpaper and glass tint for Chief and every bot."
      : "Replaces the wallpaper for Chief and every bot.";
  return <dialog
    {...drop.props}
    ref={dialog}
    aria-labelledby={titleId}
    aria-describedby={helpId}
    data-wallpaper-editor=""
    style={{ ...palette, colorScheme: document.documentElement.classList.contains("dark") ? "dark" : "light" } as CSSProperties}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); close(); } }}
  >
    <style>{editorStyles + wallpaperDropStyles}</style>
    {drop.dragging && <div data-wallpaper-drop-overlay="" role="status"><strong>Drop photo to preview</strong><span>Press Done to save it.</span></div>}
    <div data-wallpaper-stage="" aria-label="Wallpaper preview">
      {hasPhoto && draft && <img src={draft.image} alt="" onError={() => setImageFailed(true)} />}
      <div data-wallpaper-shade="" />
      {!hasPhoto && <div data-wallpaper-preview-note=""><span>{imageFailed ? "Photo preview unavailable" : "No wallpaper"}</span><p>{imageFailed ? "Choose another photo to preview it." : "Choose a photo from your phone or computer."}</p></div>}
    </div>
    <div data-wallpaper-sheet="" aria-busy={busy}>
      <div data-wallpaper-title="">
        <button ref={cancelButton} type="button" onClick={close} disabled={saving}>Cancel</button>
        <h2 id={titleId}>Wallpaper</h2>
        <button type="button" data-wallpaper-done="" onClick={() => void save()} disabled={doneDisabled}>{saving ? "Saving…" : "Done"}</button>
      </div>
      {slow && <p role="status">Still waiting for confirmation. You don’t need to press Done again.</p>}
      {error && <p role="alert" data-wallpaper-error="">{error}</p>}
      <input ref={chooser} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/bmp" aria-label="Choose wallpaper photo" tabIndex={-1} hidden onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        void choose(file);
      }} />
      <button type="button" data-wallpaper-choose="" onClick={() => chooser.current?.click()} disabled={busy}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m3 17 5-5 4 4 4-5 5 6" /></svg>
        {preparing ? "Preparing photo…" : draft ? "Change photo" : "Choose a photo"}
        {!preparing && <span aria-hidden="true" data-wallpaper-drop-hint="">or drop one here</span>}
      </button>
      <p id={helpId} className="sr-only">Changes apply when you press Done.</p>
      <label data-wallpaper-line="">
        <span>Match colours</span>
        <input type="checkbox" role="switch" checked={draft?.matchColors ?? true} disabled={!draft || busy} onChange={(event) => setDraft((value) => value && ({ ...value, matchColors: event.target.checked }))} />
      </label>
      <div data-wallpaper-dim="">
        <div data-wallpaper-line=""><label htmlFor={dimId}>Dim</label><output htmlFor={dimId}>{draft?.dim ?? 35}%</output></div>
        <input id={dimId} type="range" min={0} max={100} step={1} value={draft?.dim ?? 35} disabled={!draft || busy} onChange={(event) => setDraft((value) => value && ({ ...value, dim: Number(event.target.value) }))} />
      </div>
      <div data-tint-looks="" role="group" aria-label="Glass looks">
        {([["Clear", 0, 0], ["Soft", 25, 35], ["Rich", 60, 75]] as const).map(([label, strength, opacity]) =>
          <button key={label} type="button" disabled={busy} aria-pressed={tint.strength === strength && (!draft || boxValue === opacity)}
            onClick={() => {
              setSharePhoto(false);
              setDraft(previous => previous && withBoxOpacity(previous, opacity));
              setTint(previous => ({ ...previous, strength }));
              setTintTouched(true);
            }}>{label}</button>)}
      </div>
      <div data-wallpaper-dim="">
        <div data-wallpaper-line=""><label htmlFor={boxesId}>Glass opacity</label><output htmlFor={boxesId}>{boxValue === 0 ? "Clear" : boxValue >= 100 ? "Solid" : `${boxValue}%`}</output></div>
        <input id={boxesId} type="range" min={0} max={100} step={5} value={boxValue} disabled={!draft || busy} onChange={(event) => setDraft((value) => value && withBoxOpacity(value, Number(event.target.value)))} />
      </div>
      <p data-wallpaper-help="">{draft ? "Glass opacity controls how much of the photo shows through. Glass tint adds colour. Clear turns both down to zero." : "Without a photo, these looks change only the tint."}</p>
      <div data-wallpaper-tint="">
        <div data-wallpaper-tint-head="">
          <label htmlFor={tintId}>Glass tint</label>
          <div data-wallpaper-tint-controls="">
            <div data-wallpaper-color="">
              <label htmlFor={tintColorId}>Tint colour</label>
              <input
                id={tintColorId}
                type="color"
                value={tint.color}
                disabled={busy}
                onChange={(event) => {
                  const color = event.target.value.toLowerCase();
                  setTint((previous) => ({ ...previous, color }));
                  setTintTouched(true);
                }}
              />
            </div>
            <output htmlFor={tintId}>{tint.strength === 0 ? "Off" : `${tint.strength}%`}</output>
          </div>
        </div>
        <input
          id={tintId}
          type="range"
          min={0}
          max={100}
          step={1}
          value={tint.strength}
          aria-valuetext={tint.strength === 0 ? "Off" : `${tint.strength}%`}
          disabled={busy}
          onChange={(event) => {
            const strength = event.target.valueAsNumber;
            setTint((previous) => ({ ...previous, strength }));
            setTintTouched(true);
          }}
        />
        <div
          ref={preview}
          data-wallpaper-preview=""
          data-wallpaper-tint-preview=""
          data-wallpaper-has-photo={hasPhoto ? "" : undefined}
          aria-label="Glass tint preview"
          style={{ "--hotz-glass-tint": glassTintCss(tint, palette["--wallpaper-ink"] === "light") } as CSSProperties}
        >
          {hasPhoto && draft ? <>
            <img src={draft.image} alt="" onError={() => setImageFailed(true)} />
            <div data-wallpaper-shade="" />
          </> : <div data-wallpaper-glass-backdrop="" aria-hidden="true" />}
          <div data-wallpaper-sample="" aria-hidden="true">This is how replies look.</div>
        </div>
      </div>
      <div data-wallpaper-line=""><label htmlFor={scopeId}>Apply to</label><select id={scopeId} value={scope} disabled={busy} onChange={(event) => { setSharePhoto(false); setScope(event.target.value as "bot" | "all"); }}><option value="bot">{name} only</option><option value="all">All bots</option></select></div>
      {scope === "all" && draft && <label data-wallpaper-line="">
        <span>Copy this wallpaper to all bots</span>
        <input type="checkbox" role="switch" checked={sharePhoto} disabled={busy}
          onChange={(event) => setSharePhoto(event.target.checked)} />
      </label>}
      {needsCopy && <p data-wallpaper-help="">Glass opacity is saved with the photo. Choose this bot only or confirm copying the photo to all bots.</p>}
      {!needsCopy && scope === "all" && (sendsPhoto || tintChanged) && !explicitClear && <p data-wallpaper-help="">{scopeHelp}</p>}
      {(draft || (scope === "all" && !explicitClear)) && <button type="button" data-wallpaper-remove="" disabled={busy} onClick={() => { setDraft(null); setExplicitClear(true); setError(""); }}>{scope === "all" ? "Remove wallpaper from all bots" : "Remove wallpaper"}</button>}
      {scope === "all" && !draft && explicitClear && <p data-wallpaper-help="">Press Done to remove the wallpaper from every bot.</p>}

      <span role="status" className="sr-only">{preparing ? "Preparing your photo" : saving ? (sendsPhoto ? "Saving wallpaper" : "Saving glass tint") : ""}</span>
    </div>
  </dialog>;
}

const editorStyles = `
[data-wallpaper-editor] { color-scheme:light dark; position:fixed; inset:0; margin:auto; padding:0; width:min(760px,calc(100vw - 48px)); height:min(850px,calc(100dvh - 48px)); max-width:none; max-height:none; border:1px solid var(--wallpaper-border); border-radius:28px; overflow:hidden; background:var(--wallpaper-surface-strong,#101c19); color:var(--wallpaper-text,#f5f7f5); font:inherit; box-shadow:0 22px 90px #0008; }
[data-wallpaper-editor][open] { display:flex; flex-direction:column; }
[data-wallpaper-editor]::backdrop { background:#0007; }
[data-wallpaper-editor] * { box-sizing:border-box; }
[data-wallpaper-editor] button,[data-wallpaper-editor] select,[data-wallpaper-editor] input { font:inherit; accent-color:var(--wallpaper-accent,#e5d49d); }
[data-wallpaper-editor] button { cursor:pointer; border:0; color:inherit; }
[data-wallpaper-editor] button:disabled,[data-wallpaper-editor] input:disabled,[data-wallpaper-editor] select:disabled { opacity:.5; cursor:default; }
[data-wallpaper-editor] :is(button,input,select):focus-visible { outline:2px solid var(--wallpaper-accent,#e5d49d); outline-offset:3px; }
[data-wallpaper-stage] { position:relative; flex:1 1 180px; min-height:104px; overflow:hidden; background:var(--wallpaper-surface-strong,#101c19); }
[data-wallpaper-stage] > img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; object-position:center 45%; }
[data-wallpaper-shade] { position:absolute; inset:0; background-image:var(--wallpaper-overlay); pointer-events:none; }
[data-wallpaper-preview-note] { position:absolute; bottom:16px; left:24px; right:24px; width:fit-content; max-width:calc(100% - 48px); padding:12px 16px; border:1px solid var(--wallpaper-border); border-radius:17px 17px 17px 5px; background:var(--wallpaper-surface-strong,#101c19); color:var(--wallpaper-text,#f5f7f5); font-size:14px; line-height:1.5; }
[data-wallpaper-preview-note] span { font-size:12px; color:var(--wallpaper-text-muted,#cbd4ce); }
[data-wallpaper-preview-note] p { margin:3px 0 0; }
[data-wallpaper-sheet] { --inset:24px; flex:none; max-height:calc(100% - 104px); padding:0 24px max(20px,env(safe-area-inset-bottom)); overflow:auto; scroll-padding-block:64px 12px; background:var(--wallpaper-surface-strong,#101c19); border-top:1px solid var(--wallpaper-border); border-radius:27px 27px 0 0; position:relative; margin-top:-1px; }
[data-wallpaper-title] { position:sticky; top:0; z-index:2; display:grid; grid-template-columns:1fr auto 1fr; align-items:center; min-height:56px; padding-block:6px; gap:8px; background:rgb(from var(--wallpaper-surface-strong) r g b / 1); margin-inline:calc(-1 * var(--inset)); padding-inline:var(--inset); }
[data-wallpaper-title] h2 { margin:0; font-size:17px; font-weight:600; }
[data-wallpaper-title] button { min-height:44px; padding:0 3px; background:transparent; text-align:left; font-size:14px; width:fit-content; }
[data-wallpaper-title] button:focus-visible { outline-offset:-2px; border-radius:8px; }
[data-wallpaper-title] [data-wallpaper-done] { justify-self:end; text-align:right; font-weight:600; color:var(--wallpaper-accent,#e5d49d); }
[data-wallpaper-drop-hint] { margin-left:-6px; }
@media (hover:none) { [data-wallpaper-drop-hint] { display:none } }
[data-wallpaper-choose] { width:100%; display:flex; align-items:center; justify-content:center; gap:10px; min-height:49px; border-radius:16px; background:var(--wallpaper-surface-user,#29352e); box-shadow:inset 0 0 0 1px var(--wallpaper-border); color:var(--wallpaper-accent,#e5d49d)!important; margin:8px 0; }
[data-wallpaper-help] { color:var(--wallpaper-text-muted,#cbd4ce); font-size:12px; line-height:1.5; margin:5px 0 7px; }
[data-wallpaper-line] { display:flex; align-items:center; justify-content:space-between; gap:16px; min-height:44px; font-size:15px; }
[data-wallpaper-line] > span { min-width:0; }
[data-wallpaper-line] input[role=switch] { appearance:none; -webkit-appearance:none; flex:none; width:45px; height:27px; border-radius:27px; background:var(--wallpaper-surface-user,#29352e); border:1px solid var(--wallpaper-border); position:relative; cursor:pointer; }
[data-wallpaper-line] input[role=switch]::after { content:''; position:absolute; width:19px; height:19px; border-radius:50%; left:3px; top:3px; background:var(--wallpaper-text,#f5f7f5); }
[data-wallpaper-line] input[role=switch]:checked { background:var(--wallpaper-accent,#e5d49d); }
[data-wallpaper-line] input[role=switch]:checked::after { left:21px; background:var(--wallpaper-accent-text,#132017); }
[data-wallpaper-line] output { color:var(--wallpaper-text-muted,#cbd4ce); font-variant-numeric:tabular-nums; }
[data-wallpaper-dim] input[type=range] { display:block; width:100%; min-height:44px; margin:-8px 0 0; cursor:pointer; }
[data-tint-looks] { display:flex; gap:8px; margin-block:6px; }
[data-tint-looks] button { flex:1; min-height:44px; border-radius:999px; background:transparent; box-shadow:inset 0 0 0 1px var(--wallpaper-border); }
[data-tint-looks] button[aria-pressed=true] { background:var(--wallpaper-accent); color:var(--wallpaper-accent-text); }
[data-wallpaper-tint] { margin:2px 0 6px; }
[data-wallpaper-tint-head] { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:44px; font-size:15px; flex-wrap:wrap; }
[data-wallpaper-tint-head] > label { min-width:0; }
[data-wallpaper-tint-controls] { display:flex; align-items:center; gap:10px; margin-left:auto; }
[data-wallpaper-tint-controls] output { min-width:3ch; text-align:right; color:var(--wallpaper-text-muted,#cbd4ce); font-variant-numeric:tabular-nums; }
[data-wallpaper-color] { display:inline-flex; align-items:center; gap:6px; min-height:44px; padding:0 4px 0 11px; border-radius:999px; background:var(--wallpaper-surface-user,#29352e); border:1px solid var(--wallpaper-border); font-size:13px; color:var(--wallpaper-text-muted,#cbd4ce); }
[data-wallpaper-color]:has(input:disabled) { opacity:.5; }
[data-wallpaper-color] label { cursor:pointer; }
[data-wallpaper-color] input[type=color] { width:44px; height:44px; padding:8px; border:0; border-radius:999px; background:transparent; cursor:pointer; flex:none; }
[data-wallpaper-color] input[type=color]::-webkit-color-swatch-wrapper { padding:0; }
[data-wallpaper-color] input[type=color]::-webkit-color-swatch { border:1.5px solid var(--wallpaper-border); border-radius:999px; box-shadow:inset 0 0 0 1px rgb(255 255 255 / .28); }
[data-wallpaper-color] input[type=color]::-moz-color-swatch { border:1.5px solid var(--wallpaper-border); border-radius:999px; box-shadow:inset 0 0 0 1px rgb(255 255 255 / .28); }
[data-wallpaper-tint] input[type=range] { display:block; width:100%; min-height:44px; margin:-6px 0 4px; cursor:pointer; }
[data-wallpaper-preview] { position:relative; display:flex; align-items:center; min-height:96px; padding:18px 20px; margin:2px 0 6px; border:1px solid var(--wallpaper-border); border-radius:18px; overflow:hidden; background:var(--wallpaper-surface-strong,#101c19); isolation:isolate; }
[data-wallpaper-preview] > img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; object-position:center top; pointer-events:none; }
[data-wallpaper-glass-backdrop] { position:absolute; inset:0; pointer-events:none; background:radial-gradient(circle at 18% 22%,color-mix(in srgb,var(--wallpaper-accent,#e5d49d) 36%,transparent),transparent 52%),radial-gradient(circle at 82% 76%,color-mix(in srgb,var(--wallpaper-text,#f5f7f5) 22%,transparent),transparent 56%),linear-gradient(135deg,color-mix(in srgb,var(--wallpaper-text,#f5f7f5) 12%,var(--wallpaper-surface-strong,#101c19)) 0%,var(--wallpaper-surface-strong,#101c19) 48%,color-mix(in srgb,var(--wallpaper-accent,#e5d49d) 18%,var(--wallpaper-surface-strong,#101c19)) 100%); }
[data-wallpaper-sample] { position:relative; z-index:1; max-width:100%; padding:14px 19px; border:1px solid var(--wallpaper-border); border-radius:18px; background-color:var(--wallpaper-surface); color:var(--wallpaper-text); text-shadow:var(--wallpaper-text-shadow); font-size:14px; line-height:1.5; pointer-events:none; }
@supports (backdrop-filter:blur(1px)) {
  @media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
    [data-wallpaper-sample] { background-image:linear-gradient(var(--hotz-glass-tint,transparent),var(--hotz-glass-tint,transparent)); backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-blur))) saturate(var(--hotz-saturation,120%)); -webkit-backdrop-filter:blur(var(--hotz-blur,var(--wallpaper-blur))) saturate(var(--hotz-saturation,120%)); box-shadow:var(--hotz-rim,inset 0 1px 1px #ffffff52,inset 0 -1px 1px #bedfff26,0 4px 18px #0002); }
    [data-wallpaper-preview]:not([data-wallpaper-has-photo]) [data-wallpaper-sample] { background-color:transparent; backdrop-filter:blur(var(--hotz-blur,14px)) saturate(var(--hotz-saturation,135%)); -webkit-backdrop-filter:blur(var(--hotz-blur,14px)) saturate(var(--hotz-saturation,135%)); }
  }
}
[data-wallpaper-line] select { max-width:65%; min-height:44px; padding:0 7px; background:var(--wallpaper-surface-strong,#101c19); color:var(--wallpaper-text-muted,#cbd4ce); border:0; border-radius:8px; text-overflow:ellipsis; }
[data-wallpaper-remove] { display:block; min-height:44px; background:transparent; padding:0; text-decoration:underline; text-underline-offset:3px; font-size:13px!important; }
[data-wallpaper-error] { scroll-margin-top:64px; margin:8px 0 0; padding:10px 12px; border:1px solid #ffb4aa; border-radius:10px; background:#431c19; color:#ffdad5; font-size:13px; line-height:1.5; }
@media (max-width:600px) { [data-wallpaper-editor] { width:100%; height:100dvh; margin:0; border:0; border-radius:0; } [data-wallpaper-stage] { flex:1 1 150px; min-height:96px; } [data-wallpaper-sheet] { max-height:calc(100% - 96px); --inset:23px; padding-inline:23px; } }
@media (max-width:360px) { [data-wallpaper-sheet] { --inset:16px; padding-inline:16px; } [data-wallpaper-line],[data-wallpaper-tint-head] { font-size:14px; gap:8px; } [data-wallpaper-color] { font-size:12px; padding-left:8px; } [data-wallpaper-title] { gap:4px; } }
@media (forced-colors:active) { [data-wallpaper-editor] { border:1px solid CanvasText; } [data-wallpaper-sheet],[data-wallpaper-preview-note],[data-wallpaper-sample] { background:Canvas; color:CanvasText; } [data-wallpaper-glass-backdrop] { display:none; } [data-wallpaper-line] input[role=switch] { appearance:auto; } [data-wallpaper-line] input[role=switch]::after { display:none; } }
`;
