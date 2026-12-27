import { Component, useEffect, useSyncExternalStore, type ReactNode, type ComponentType } from "react";
import { createExternalStore, storageGet, storageSet, useStyleSheet } from "./ui-shared";

type Visuals = typeof import("./hotz-trial-visuals");
const visuals = createExternalStore<Visuals | null>(null);
let loading: Promise<void> | undefined;
export function PearlChief(props: React.ComponentProps<Visuals["PearlChief"]>) {
  const trial = visuals.use();
  return trial ? <trial.PearlChief {...props} /> : null;
}

/** This experiment belongs to this browser, never to the shared team settings. */
export const HOTZ_TRIAL_KEY = "hotz:trial:v3";
const CHANGED = "hotz:chief-interface-trial-changed";
let fallback: boolean | null = null;
function readTrial() {
  if (typeof window === "undefined") return false;
  return fallback ?? storageGet(HOTZ_TRIAL_KEY) === "on";
}
function subscribe(update: () => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === HOTZ_TRIAL_KEY || event.key === null) update(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGED, update);
  return () => { window.removeEventListener("storage", onStorage); window.removeEventListener(CHANGED, update); };
}
export function setHotzTrial(on: boolean) {
  const value = on ? "on" : "off";
  storageSet(HOTZ_TRIAL_KEY, value);
  fallback = storageGet(HOTZ_TRIAL_KEY) === value ? null : on;
  window.dispatchEvent(new Event(CHANGED));
}

// Keep the host composer outside this boundary, even when the trial header fails.
export class TrialBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError(error: unknown) {
    if (!readTrial()) throw error;
    return { failed: true };
  }
  componentDidCatch() {
    setHotzTrial(false);
    this.setState({ failed: false });
  }
  render() { return this.state.failed ? null : this.props.children; }
}
export function withTrialRecovery<P extends object>(View: ComponentType<P>) {
  return function RecoverableView(props: P) {
    return <TrialBoundary><View {...props} /></TrialBoundary>;
  };
}

let trialOwners = 0;
export function useHotzTrial() {
  const selected = useSyncExternalStore(subscribe, readTrial, () => false);
  const trial = visuals.use();
  useEffect(() => {
    if (!selected || trial) return;
    loading ??= import("./hotz-trial-visuals").then(visuals.set).catch(() => {
      loading = undefined;
      if (readTrial()) setHotzTrial(false);
    });
  }, [selected, trial]);
  const active = selected && !!trial;
  useStyleSheet("hotz-local-trial-style", trial?.HOTZ_TRIAL_CSS ?? "", active);
  useEffect(() => {
    if (!active) return;
    trialOwners += 1;
    document.documentElement.dataset.hotzTrial = "on";
    return () => {
      trialOwners -= 1;
      if (!trialOwners) delete document.documentElement.dataset.hotzTrial;
    };
  }, [active]);
  return selected;
}

/** Keep the default-Chief decision identical in the roster, header and settings. */
export function isDefaultChief(isChief: boolean | undefined, avatar: unknown, look?: { color?: string | null; shape?: string | null; eyes?: string | null; eyeColor?: string | null } | null) {
  return Boolean(isChief && !avatar && !look?.color && !look?.shape && !look?.eyes && !look?.eyeColor);
}
