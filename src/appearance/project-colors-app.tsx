import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { projectColorContract } from "./project-colors-contract";
import {
  assignAutomaticColors,
  getProjectColor,
  projectColorPalette,
  type ProjectColorName,
} from "./project-colors";

const CheckIcon = ({ className, stroke }: { className: string; stroke: string }) => (
  <svg className={className} viewBox="0 0 20 20" fill="none" stroke={stroke} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4 10 4 4 8-8" />
  </svg>
);

/** Every project and folder color key, oldest first, so automatic colors can avoid each other. */
export const ColorKeysContext = createContext<readonly string[]>([]);

export function useProjectColors(keysOldestFirst?: readonly string[]) {
  const contextKeys = useContext(ColorKeysContext);
  const keys = keysOldestFirst ?? contextKeys;
  const query = experimental_useRpcQuery({
    contract: projectColorContract,
    method: "listProjectColors",
    input: null,
  });
  const mutation = experimental_useRpcMutation({
    contract: projectColorContract,
    method: "setProjectColor",
    optimistic({ projectId, colorName }, cache) {
      cache.update("listProjectColors", null, (current) => {
        const next = { ...current };
        if (colorName === null) delete next[projectId];
        else next[projectId] = colorName;
        return next;
      });
    },
  });

  const overrides = query.data ?? {};
  const automatic = assignAutomaticColors(keys, overrides);
  return {
    getColor: (projectId: string) => getProjectColor(projectId, overrides, automatic),
    automaticColor: (projectId: string) => getProjectColor(projectId, {}, automatic),
    setColor: async (projectId: string, colorName: ProjectColorName) => {
      await mutation.mutate({ projectId, colorName });
    },
    resetColor: async (projectId: string) => {
      await mutation.mutate({ projectId, colorName: null });
    },
    pendingProjectId: mutation.pendingInputs.at(-1)?.projectId ?? null,
    error: query.error ?? mutation.error,
    refetch: query.refetch,
  };
}

export function ProjectColorPicker({ colorKey, name, children }: {
  colorKey: string;
  name: string;
  children: (trigger: ReactNode) => ReactNode;
}) {
  const colors = useProjectColors();
  const color = colors.getColor(colorKey);
  const pending = colors.pendingProjectId === colorKey;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  async function choose(name: ProjectColorName | null) {
    setOpen(false);
    triggerRef.current?.focus();
    try {
      if (name === null) await colors.resetColor(colorKey);
      else await colors.setColor(colorKey, name);
    } catch {
      // The hook exposes the write error and rolls back the predicted color.
    }
  }

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      aria-label={`Color for ${name}`}
      aria-expanded={open}
      aria-controls={panelId}
      title={`${name}: ${color.isOverride ? color.label : `Automatic (${color.label})`}`}
      onClick={() => setOpen((current) => !current)}
      className="flex size-8 shrink-0 items-center justify-center rounded-md outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:size-11"
    >
      <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke={color.accent} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3a9 9 0 1 0 0 18h1.5a1.5 1.5 0 0 0 1.2-2.4 1.5 1.5 0 0 1 1.2-2.4H17a4 4 0 0 0 4-4A9 9 0 0 0 12 3Z" />
        <circle cx="7.5" cy="12" r=".7" fill={color.accent} stroke="none" />
        <circle cx="9.5" cy="7.5" r=".7" fill={color.accent} stroke="none" />
        <circle cx="15" cy="7.5" r=".7" fill={color.accent} stroke="none" />
      </svg>
    </button>
  );

  return (
    <div ref={rootRef} onKeyDown={(event) => {
      if (event.key === "Escape" && open) {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }}>
      {children(trigger)}
      {open && (
        <div id={panelId} role="group" aria-label={`Colors for ${name}`} className="mb-1 ml-auto mr-1 w-fit rounded-lg border border-border bg-popover p-2 shadow-sm">
          <div className="mb-1.5 text-[11px] font-medium text-popover-foreground">Color for {name}</div>
          <div className="grid grid-cols-3 gap-1.5">
            {projectColorPalette.map((option) => (
              <button
                key={option.name}
                type="button"
                aria-label={`${option.label} for ${name}`}
                aria-pressed={color.isOverride && color.name === option.name}
                title={option.label}
                disabled={pending}
                onClick={() => void choose(option.name)}
                className="flex size-9 items-center justify-center rounded-md outline-none ring-offset-2 ring-offset-popover hover:brightness-110 focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-wait pointer-coarse:size-11"
                style={{ backgroundColor: option.accent }}
              >
                {color.isOverride && color.name === option.name && <CheckIcon className="size-5" stroke="white" />}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-pressed={!color.isOverride}
            disabled={pending}
            onClick={() => void choose(null)}
            className="mt-2 flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-popover-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-wait pointer-coarse:py-3"
          >
            <span>Automatic ({colors.automaticColor(colorKey).label})</span>
            {!color.isOverride && <CheckIcon className="size-4 shrink-0" stroke="currentColor" />}
          </button>
        </div>
      )}
      {colors.error && <span role="alert" className="mb-1 block rounded border border-border bg-popover p-2 text-xs text-destructive">Couldn’t save or load the color. Try again.</span>}
    </div>
  );
}
