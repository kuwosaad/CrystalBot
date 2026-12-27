import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { teamContract } from "../team/team";

/** One signature curve for every move: quick start, soft landing. */
export const EASE = "cubic-bezier(.2,.8,.2,1)";

/** Subtle spring-like settle for hover, tap, and micro-delight. */
export const SPRING_EASE = "cubic-bezier(.22,1.25,.36,1)";

/**
 * "full" animates, "reduced" keeps fades but drops every movement and loop
 * (the OS reduced-motion setting), "off" is the Sidebar animations setting
 * turned off: everything changes instantly.
 */
export type MotionLevel = "full" | "reduced" | "off";

/** Returns a subtle tactile press/release style for interactive controls. */
export function pressTransformStyle(
  pressed: boolean,
  motion: MotionLevel,
  baseTransition?: string,
): { transform?: string; transition?: string } {
  if (motion === "off") return { transition: "none" };
  if (motion !== "full") return baseTransition ? { transition: baseTransition } : {};
  const transformTransition = pressed ? `transform 90ms ${EASE}` : `transform 200ms ${SPRING_EASE}`;
  return {
    transform: pressed ? "scale(0.985)" : "none",
    transition: baseTransition ? `${baseTransition}, ${transformTransition}` : transformTransition,
  };
}

function useEnterMotion<T extends HTMLElement = HTMLDivElement>(
  startTransform: string,
  durationMs: number,
  delayMs = 0,
): RefObject<T | null> {
  const motion = useMotionLevel();
  const ref = useRef<T | null>(null);

  useLayoutEffect(() => {
    if (motion === "off") return;
    const keyframes = motion === "full"
      ? [{ opacity: 0, transform: startTransform }, { opacity: 1, transform: "none" }]
      : [{ opacity: 0 }, { opacity: 1 }];
    const animation = ref.current?.animate?.(keyframes, {
      duration: motion === "full" ? durationMs : 150,
      delay: motion === "full" ? delayMs : 0,
      easing: EASE,
      fill: "both",
    });
    return () => animation?.cancel?.();
  }, [motion, startTransform, durationMs, delayMs]);

  return ref;
}

/**
 * Entrance motion for in-chat Ask, Approval, and Result cards.
 * GPU-only (transform + opacity), collapses to fade under reduced motion,
 * and disables cleanly when Sidebar animations are off.
 */
export function useCardEnterMotion<T extends HTMLElement = HTMLDivElement>(options?: {
  delayMs?: number;
  distancePx?: number;
  durationMs?: number;
}): RefObject<T | null> {
  return useEnterMotion<T>(
    `translate3d(0, ${options?.distancePx ?? 6}px, 0) scale(0.988)`,
    options?.durationMs ?? 220,
    options?.delayMs ?? 0,
  );
}

/**
 * Entrance motion for right-side result panels and modal/add-bot sheets.
 * Uses transform + opacity only, with automatic reduced-motion and off handling.
 */
export function usePanelEnterMotion<T extends HTMLElement = HTMLDivElement>(options?: {
  from?: "right" | "bottom";
  durationMs?: number;
}): RefObject<T | null> {
  const startTransform = (options?.from ?? "right") === "bottom"
    ? "translate3d(0, 10px, 0)"
    : "translate3d(12px, 0, 0)";
  return useEnterMotion<T>(startTransform, options?.durationMs ?? 210);
}

const reducedMotionQuery = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    (listener) => {
      const query = reducedMotionQuery();
      query?.addEventListener?.("change", listener);
      return () => query?.removeEventListener?.("change", listener);
    },
    () => reducedMotionQuery()?.matches ?? false,
    () => false,
  );
}

export function useMotionLevel(): MotionLevel {
  const query = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  const reduced = usePrefersReducedMotion();
  if (query.data && !query.data.animations) return "off";
  return reduced ? "reduced" : "full";
}
