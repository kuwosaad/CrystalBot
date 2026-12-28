import { eyeColorHex, eyePalette } from "./eye-colors";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EASE, useMotionLevel, type MotionLevel } from "./motion";
import type { RoleEyes, RoleShape } from "../team/team";
import { useHoverPress, usePageVisible, onLoaded } from "../interface/ui-shared";

export type AvatarDotTone = "needsYou" | "running" | "result" | "idle";
export interface AvatarDotInfo { color: string; label: string; tone: AvatarDotTone; }
export type AvatarMood = "idle" | "working" | "waiting" | "done" | "error";
export type AvatarExpression = "neutral" | "happy" | "thinking" | "focused" | "wide" | "sleepy" | "sideways" | "curious" | "sparkle" | "error" | "wink" | "nap" | "loved" | "oops";
export type AvatarColorId = "pearl" | "copper" | "obsidian" | "blue" | "violet" | "emerald" | "rose" | "amber" | "cyan" | "indigo" | "teal" | "orchid" | "slate";
export interface AvatarColorOption { id: AvatarColorId; label: string; swatch: string; }
interface BotPalette { light: string; mid: string; dark: string; eye: string; visor: string; ring: string; }

const p = (light: string, mid: string, dark: string, eye: string, visor: string, ring: string): BotPalette => ({ light, mid, dark, eye, visor, ring });
const PALETTES_BY_ID: Record<AvatarColorId, BotPalette> = {
  pearl: p("#fff6f7", "#e3d0d2", "#8f7d80", "#1b181d", "#1b181d", "rgba(255,255,255,0.18)"),
  copper: p("#fdba74", "#ea580c", "#7c2d12", "#1b181d", "#1b181d", "rgba(255,255,255,0.18)"),
  obsidian: p("#52525b", "#202026", "#09090b", "#fafafa", "#0c0d12", "rgba(255,255,255,0.16)"),
  blue: p("#93c5fd", "#2563eb", "#1e3a8a", "#f8fafc", "#0b1120", "rgba(147,197,253,0.28)"),
  violet: p("#c4b5fd", "#7c3aed", "#4c1d95", "#faf5ff", "#120c21", "rgba(196,181,253,0.28)"),
  emerald: p("#6ee7b7", "#059669", "#064e3b", "#f0fdf4", "#081713", "rgba(110,231,183,0.28)"),
  rose: p("#fda4af", "#e11d48", "#881337", "#fff1f2", "#1a0a10", "rgba(253,164,175,0.28)"),
  amber: p("#fcd34d", "#d97706", "#78350f", "#fffbeb", "#191108", "rgba(252,211,77,0.28)"),
  cyan: p("#67e8f9", "#0891b2", "#164e63", "#ecfeff", "#08151a", "rgba(103,232,249,0.28)"),
  indigo: p("#a5b4fc", "#4f46e5", "#312e81", "#eef2ff", "#0d0d21", "rgba(165,180,252,0.28)"),
  teal: p("#5eead4", "#0d9488", "#134e4a", "#f0fdfa", "#071716", "rgba(94,234,212,0.28)"),
  orchid: p("#f0abfc", "#c026d3", "#701a75", "#fdf4ff", "#19091c", "rgba(240,171,252,0.28)"),
  slate: p("#cbd5e1", "#475569", "#1e293b", "#f8fafc", "#0f141c", "rgba(203,213,225,0.25)"),
};
const PRESET_IDS: Record<string, AvatarColorId> = { builder: "blue", researcher: "violet", applications: "emerald", designer: "rose" };
const FALLBACK_IDS: readonly AvatarColorId[] = ["amber", "cyan", "indigo", "teal", "orchid", "slate"];
const ROLE_ALIASES: Record<string, AvatarColorId> = { copper: "copper", gold: "amber", leaf: "emerald" };
const HEX_RE = /^#([0-9a-f]{6})$/i;

function mixHex(rgb: readonly number[], target: readonly number[], ratio: number): string {
  return `#${rgb.map((channel, index) => Math.round(channel + (target[index] - channel) * ratio).toString(16).padStart(2, "0")).join("")}`;
}

function paletteFromHex(hex: string): BotPalette {
  const match = HEX_RE.exec(hex.trim());
  if (!match) return PALETTES_BY_ID.slate;
  const value = parseInt(match[1], 16);
  const rgb = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
  const ring = rgb.map((channel) => Math.min(255, Math.round(channel + (255 - channel) * 0.45))).join(",");
  return p(mixHex(rgb, [255, 255, 255], 0.55), `#${match[1].toLowerCase()}`, mixHex(rgb, [0, 0, 0], 0.42), "#f8fafc", mixHex(rgb, [10, 12, 18], 0.88), `rgba(${ring},0.28)`);
}

export const AVATAR_COLOR_OPTIONS: readonly AvatarColorOption[] = (
  [["pearl", "Pearl"], ["obsidian", "Midnight"], ["amber", "Amber"], ["cyan", "Cyan"], ["indigo", "Indigo"], ["teal", "Teal"], ["orchid", "Orchid"], ["copper", "Copper"], ["slate", "Slate"]] as const
).map(([id, label]) => ({ id, label, swatch: PALETTES_BY_ID[id].mid }));

export function isAvatarColorId(value: unknown): value is AvatarColorId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PALETTES_BY_ID, value);
}
export function paletteByColorId(colorId: AvatarColorId): BotPalette { return PALETTES_BY_ID[colorId]; }

export function hashName(name: string): number {
  let hash = 2166136261;
  const normalized = name.trim().toLocaleLowerCase();
  for (let index = 0; index < normalized.length; index += 1) {
    hash = Math.imul(hash ^ normalized.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

export function nextRandom(state: { seed: number }): number {
  let value = (state.seed + 0x6d2b79f5) | 0;
  state.seed = value;
  value = Math.imul(value ^ (value >>> 15), value | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
}

export function paletteForAgent(name: string, lead?: boolean, color?: AvatarColorId | string | null): BotPalette {
  if (typeof color === "string") {
    const trimmed = color.trim();
    const lowered = trimmed.toLocaleLowerCase();
    if (isAvatarColorId(lowered)) return PALETTES_BY_ID[lowered];
    if (Object.prototype.hasOwnProperty.call(ROLE_ALIASES, lowered)) return PALETTES_BY_ID[ROLE_ALIASES[lowered]];
    if (HEX_RE.test(trimmed)) return paletteFromHex(trimmed);
  }
  if (lead) return PALETTES_BY_ID.pearl;
  const key = name.trim().toLocaleLowerCase();
  return PALETTES_BY_ID[PRESET_IDS[key] ?? FALLBACK_IDS[hashName(key) % FALLBACK_IDS.length]];
}

export function moodFromDot(dot: AvatarDotInfo): AvatarMood {
  if (dot.label === "Stopped" || dot.label === "Send failed") return "error";
  if (dot.label === "Review blocked" || dot.label === "Review found issues") return "error";
  if (dot.tone === "needsYou") return "waiting";
  if (dot.tone === "running") return "working";
  return dot.tone === "result" && dot.label === "New result" ? "done" : "idle";
}

function hasLightEyes(palette: BotPalette): boolean {
  const [red, green, blue] = [1, 3, 5].map((offset) => {
    const value = parseInt(palette.mid.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722 < 0.18;
}

const BODY_PATHS: Record<RoleShape, string> = {
  round: "M0-16A16 16 0 1 1 0 16A16 16 0 1 1 0-16Z",
  squircle: "M-4-15H4Q15-15 15-4V4Q15 15 4 15H-4Q-15 15-15 4V-4Q-15-15-4-15Z",
  capsule: "M-4.5-12.5H4.5A12.5 12.5 0 0 1 4.5 12.5H-4.5A12.5 12.5 0 0 1-4.5-12.5Z",
  egg: "M0-16.5C9-16.5 15-7 15 3C15 11 8.5 16 0 16C-8.5 16-15 11-15 3C-15-7-9-16.5 0-16.5Z",
  ghost: "M-14 14V-2A14 14 0 0 1 14-2V14L9.3 10.5L4.7 14L0 10.5L-4.7 14L-9.3 10.5Z",
  kitty: "M-13.5-5L-11.5-17L-3.5-13Q0-14 3.5-13L11.5-17L13.5-5C18 6 11 16 0 16C-11 16-18 6-13.5-5Z",
  antenna: "M-6-13H6Q15-13 15-4V5Q15 14 6 14H-6Q-15 14-15 5V-4Q-15-13-6-13Z",
};

export type EyeContour = readonly number[];
const KAPPA = 0.55228475;
function ovalContour(rx: number, ry: number, oy = 0): EyeContour {
  const kx = rx * KAPPA, ky = ry * KAPPA;
  return [0, -ry + oy, kx, -ry + oy, rx, -ky + oy, rx, oy, rx, ky + oy, kx, ry + oy, 0, ry + oy, -kx, ry + oy, -rx, ky + oy, -rx, oy, -rx, -ky + oy, -kx, -ry + oy];
}
const scaled = (coords: readonly number[]): EyeContour => coords.map((value) => value * 1.5);

export const SHAPES = {
  neutral: ovalContour(3.7, 5.2),
  wide: ovalContour(4.25, 6, -0.1),
  attentive: [-0.45, -5.6, 0.7, -5.87, 2.35, -6.37, 2.88, -4.37,
    4.27, -0.7, 3.02, 5.05, 0.3, 5.19, -2.03, 5.4, -3.55, 2.55, -3.4, -0.2,
    -3.35, -3.9, -2.56, -5.05],
  sideways: ovalContour(3.7, 3.4, 0.1),
  tiny: ovalContour(0.35, 0.35, 0),
  sleepy: scaled([0, -0.25, 1.55, -0.25, 2.25, 0.15, 2.25, 0.9, 2.25, 2.0, 1.35, 2.75, 0, 2.75, -1.35, 2.75, -2.25, 2.0, -2.25, 0.9, -2.25, 0.15, -1.55, -0.25]),
  arcUp: scaled([0, -2.45, 1.75, -2.45, 2.65, -0.55, 2.55, 0.75, 2.45, 1.45, 1.4, 0.05, 0, -0.45, -1.4, 0.05, -2.45, 1.45, -2.55, 0.75, -2.65, -0.55, -1.75, -2.45]),
  nap: scaled([0, 0.95, 1.35, 0.95, 2.25, 0.25, 2.35, 0.55, 2.4, 1.0, 1.4, 1.75, 0, 1.75, -1.4, 1.75, -2.4, 1.0, -2.35, 0.55, -2.25, 0.25, -1.35, 0.95]),
  curiousSquint: scaled([0.2, -1.0, 1.5, -1.55, 2.35, -0.9, 2.35, 0.25, 2.35, 1.45, 1.35, 2.15, 0, 2.15, -1.35, 2.15, -2.35, 1.4, -2.35, 0.35, -2.35, -0.55, -1.25, -0.45]),
  worriedL: scaled([0.4, -2.0, 1.65, -2.3, 2.25, -1.2, 2.25, 0.2, 2.25, 1.65, 1.3, 2.45, 0, 2.45, -1.3, 2.45, -2.25, 1.65, -2.25, 0.35, -2.25, -0.65, -1.0, -1.65]),
  loved: [0, -2.2, 2.6, -5.7, 6.1, -2.8, 3.9, 0.5, 2.7, 2.2, 1.2, 3.8, 0, 5, -1.2, 3.8, -2.7, 2.2, -3.9, 0.5, -6.1, -2.8, -2.6, -5.7],
};

export function contourToPath(coords: readonly number[]): string {
  const fmt = (index: number) => coords[index].toFixed(2);
  let out = `M ${fmt(0)} ${fmt(1)}`;
  for (let index = 2; index < 20; index += 6) {
    out += ` C ${fmt(index)} ${fmt(index + 1)} ${fmt(index + 2)} ${fmt(index + 3)} ${fmt(index + 4)} ${fmt(index + 5)}`;
  }
  return `${out} C ${fmt(20)} ${fmt(21)} ${fmt(22)} ${fmt(23)} ${fmt(0)} ${fmt(1)} Z`;
}

type OverlayKind = "none" | "sparkle" | "error";
export type EyePose = { left: EyeContour; right: EyeContour; overlay: OverlayKind };
export const pair = (left: EyeContour, right = left, overlay: OverlayKind = "none"): EyePose => ({ left, right, overlay });
const EXPR_POSES: Record<Exclude<AvatarExpression, "wink">, EyePose> = {
  neutral: pair(SHAPES.neutral),
  loved: pair(SHAPES.loved),
  happy: pair(SHAPES.arcUp),
  thinking: pair(SHAPES.attentive),
  focused: pair(SHAPES.neutral), // Saved looks and explicit previews can still use this value.
  wide: pair(SHAPES.wide),
  sleepy: pair(SHAPES.sleepy),
  sideways: pair(SHAPES.sideways),
  curious: pair(SHAPES.wide, SHAPES.curiousSquint),
  nap: pair(SHAPES.nap),
  sparkle: pair(SHAPES.wide),
  oops: pair(SHAPES.tiny, SHAPES.tiny, "error"),
  error: pair(SHAPES.tiny, SHAPES.tiny, "error"),
};

export function contoursForExpression(expr: AvatarExpression, winkRight = false): EyePose {
  if (expr === "wink") return winkRight ? pair(SHAPES.wide, SHAPES.arcUp) : pair(SHAPES.arcUp, SHAPES.wide);
  return EXPR_POSES[expr] ?? EXPR_POSES.neutral;
}

// A held, open asymmetry for an actual question. The short working Curious
// beat still uses its original squint on the right.
export const WAITING_EYES = pair(SHAPES.wide, ovalContour(2.8, 4.25, 0.35));
export const WORK_SIDEWAYS_EYES = pair(ovalContour(3.2, 4.55, 0.1));

const MOOD_DEFAULT_EXPR: Record<Exclude<AvatarMood, "idle">, AvatarExpression> = {
  working: "thinking", waiting: "curious", done: "happy", error: "error",
};
export function defaultExpressionForMood(mood: AvatarMood, restingEyes?: RoleEyes | null): AvatarExpression {
  return mood === "idle" ? (restingEyes ?? "neutral") : MOOD_DEFAULT_EXPR[mood];
}

export type MicroAction = "none" | "curious" | "sideways" | "wink" | "thinkRoll";
interface AvatarRefs {
  root: HTMLSpanElement | null;
  body: SVGGElement | null;
  gaze: SVGGElement | null;
  leftEye: SVGGElement | null;
  rightEye: SVGGElement | null;
  leftPath: SVGPathElement | null;
  rightPath: SVGPathElement | null;
  sparkle: SVGGElement | null;
  error: SVGGElement | null;
  halo: HTMLSpanElement | null;
}

export interface AvatarController {
  els: AvatarRefs;
  mood: AvatarMood;
  restingEyes?: RoleEyes | null;
  expressionOverride?: AvatarExpression;
  hovered: boolean;
  pressed: boolean;
  rng: { seed: number };
  phase: number;
  breathPeriod: number;
  nextBlinkAt: number;
  blinkStartAt: number;
  blinkDuration: number;
  doubleBlinkQueued: boolean;
  microAction: MicroAction;
  workBeats: MicroAction[];
  reactionUntil: number;
  microUntil: number;
  nextMicroAt: number;
  winkRight: boolean;
  targetOffsetX: number;
  nodStartAt: number;
  shakeStartAt: number;
  curGazeX: number;
  curGazeY: number;
  curHover: number;
  curPress: number;
  curLeftContour: number[];
  curRightContour: number[];
  curSparkle: number;
  curError: number;
  tapImpulseUntil: number;
  centerX: number;
  centerY: number;
  rectMeasuredAt: number;
}

export interface AgentAvatarProps {
  name: string;
  dot: AvatarDotInfo;
  lead?: boolean;
  color?: string | null;
  eyes?: RoleEyes | null;
  shape?: RoleShape | null;
  eyeColor?: string | null;
  avatar?: string | null;
  avatarStill?: string | null;
  colorId?: AvatarColorId | null;
  /** Epoch ms of a confirmed successful turn. Unread and idle alone are ambiguous. */
  successAt?: number;
  mood?: AvatarMood;
  moodOverride?: AvatarMood;
  expression?: AvatarExpression;
  motionOverride?: MotionLevel;
  /** Hold a drawn face still, except its antenna light. data-avatar-motion keeps the real setting, which the phone bar reads. */
  still?: boolean;
  size?: number;
  hovered?: boolean;
  pressed?: boolean;
  children?: ReactNode;
}
export interface BotAvatarViewProps extends Omit<AgentAvatarProps, "motionOverride"> { motion: MotionLevel; }

const EYE_SIDES = [{ side: "left", tx: -5.6 }, { side: "right", tx: 5.6 }] as const;
const SPARKLE_D = "M 0 -3.25 Q 0.45 -0.45 3.1 0 Q 0.45 0.45 0 3.25 Q -0.45 0.45 -3.1 0 Q -0.45 -0.45 0 -3.25 Z";

function useAutomaticEyes(name: string, resting: boolean, canDoze: boolean, interacting: boolean, successAt?: number) {
  const [reaction, setReaction] = useState<{ name: string; expression: "sparkle" | "happy" }>();
  const [sleep, setSleep] = useState<"sleepy" | "nap">();
  // Ignore history on mount and never replay a result when another task interrupts it.
  const last = useRef({ name, at: successAt ?? 0 });
  useEffect(() => {
    const at = successAt ?? 0;
    // Only reject old reconnect history. Delivery delay and clock skew must not shorten the smile.
    const fresh = at > last.current.at && Date.now() - at < 60_000;
    const sameBot = last.current.name === name;
    if (!sameBot || fresh) last.current = { name, at };
    if (!resting || !sameBot || !fresh) {
      setReaction(undefined);
      return;
    }
    setReaction({ name, expression: "sparkle" });
    const settle = setTimeout(() => setReaction({ name, expression: "happy" }), 620);
    const finish = setTimeout(() => setReaction(undefined), 3600);
    return () => { clearTimeout(settle); clearTimeout(finish); };
  }, [name, resting, successAt]);

  const celebration = resting && reaction?.name === name ? reaction.expression : undefined;
  const quiet = resting && canDoze && !celebration && !interacting;
  useEffect(() => {
    setSleep(undefined);
    if (!quiet) return;
    const offset = hashName(name) % 4500;
    const drowsy = setTimeout(() => setSleep("sleepy"), 25_000 + offset);
    const nap = setTimeout(() => setSleep("nap"), 45_000 + offset);
    return () => { clearTimeout(drowsy); clearTimeout(nap); };
  }, [name, quiet]);
  return { celebration, sleep: quiet ? sleep : undefined };
}

// All avatar surfaces share one startup wait. BB mounts message columns after
// the chat shell, sometimes outside the visible part of the timeline.
let animationsReady = false;
let firstMessage: Promise<void> | undefined;

function waitForMessagePaint(): Promise<void> {
  return firstMessage ??= new Promise<void>((resolve) => {
    let frame = 0;
    function release() {
      clearTimeout(timeout);
      cancelAnimationFrame(frame);
      mutations?.disconnect();
      visibility?.disconnect();
      animationsReady = true;
      resolve();
    }
    const timeout = setTimeout(release, 4000); // Empty chat, stalled load or no timeline.
    const visibility = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
      if (!frame && entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0)) {
        frame = requestAnimationFrame(release);
      }
    });
    const mutations = visibility && new MutationObserver(watchMessages);
    function watchMessages() {
      document.querySelectorAll("[data-timeline-row-id] [data-message-column]").forEach(node => visibility?.observe(node));
    }
    mutations?.observe(document.body, { childList: true, subtree: true });
    watchMessages();
  });
}

function useAvatarSource(avatar: AgentAvatarProps["avatar"], still: AgentAvatarProps["avatarStill"], motion: MotionLevel) {
  const [ready, setReady] = useState(animationsReady);
  const source = motion !== "full" && still ? still : avatar;
  const waiting = !ready && !!source && /[?&]kind=animated(?:&|$)/.test(source);
  useEffect(() => {
    if (!waiting) return;
    let mounted = true;
    void waitForMessagePaint().then(() => { if (mounted) setReady(true); });
    return () => { mounted = false; };
  }, [waiting]);
  if (!avatar) return null;
  return waiting ? still || null : source;
}

export function BotAvatarView({
  name, dot, lead, color, eyes, shape, eyeColor: eyeColorProp, avatar, avatarStill, colorId,
  mood: moodProp, moodOverride, expression: explicitExpression, successAt, motion: preference, still, size = 32, hovered: externalHovered = false, pressed: externalPressed = false, children,
}: BotAvatarViewProps) {
  const visible = usePageVisible();
  const setting = visible ? preference : "off";
  const bodyShape = shape && Object.prototype.hasOwnProperty.call(BODY_PATHS, shape) ? shape : "round";
  const palette = paletteForAgent(name, lead, color ?? colorId);
  const customEyes = eyeColorHex(eyeColorProp) !== null;
  const iris = eyePalette(eyeColorProp, hasLightEyes(palette));
  const imgSrc = useAvatarSource(avatar, avatarStill, setting);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showCustomImage = Boolean(imgSrc && failedSrc !== imgSrc);
  const motion = still && !showCustomImage && setting === "full" ? "reduced" : setting;

  const pointer = useHoverPress();
  const isHovered = externalHovered || pointer.hovered;
  const isPressed = externalPressed || pointer.pressed;
  const automatic = !explicitExpression && !showCustomImage && !moodOverride && !moodProp;
  const signal = moodOverride ?? moodProp ?? moodFromDot(dot);
  const resting = automatic && (signal === "idle" || signal === "done");
  const { celebration, sleep } = useAutomaticEyes(name, resting, !eyes, isHovered || isPressed, successAt);
  const mood = resting ? (celebration ? "done" : "idle") : signal;
  const expression = explicitExpression ?? sleep ?? (celebration === "sparkle" && setting === "full" ? celebration : undefined);
  const activeExpr = expression ?? defaultExpressionForMood(mood, eyes);
  const eyeColor = activeExpr === "loved" ? "#ff4f7b" : iris.base;
  const asking = mood === "waiting" && !explicitExpression;
  const staticContours = asking ? WAITING_EYES : contoursForExpression(activeExpr);
  const safeId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const id = (part: string) => `bb-bot-${part}-${safeId}`;

  const elsRef = useRef<AvatarRefs>({ root: null, body: null, gaze: null, leftEye: null, rightEye: null, leftPath: null, rightPath: null, sparkle: null, error: null, halo: null });
  const controllerRef = useRef<AvatarController | null>(null);
  if (motion === "full" && !showCustomImage && controllerRef.current === null) {
    const rng = { seed: hashName(name || "bot") || 1 };
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    controllerRef.current = {
      els: elsRef.current, mood, restingEyes: eyes ?? null, expressionOverride: expression, hovered: isHovered, pressed: isPressed, rng,
      phase: nextRandom(rng) * Math.PI * 2, breathPeriod: 3.25 + nextRandom(rng) * 0.95,
      nextBlinkAt: now + 700 + nextRandom(rng) * 3400, blinkStartAt: -1000, blinkDuration: 205, doubleBlinkQueued: false,
      microAction: "none", workBeats: [], reactionUntil: 0, microUntil: 0, nextMicroAt: now + (mood === "idle" && eyes ? 8000 : 800) + nextRandom(rng) * 1400,
      winkRight: nextRandom(rng) > 0.5, targetOffsetX: 0,
      nodStartAt: -1000, shakeStartAt: -1000, curGazeX: 0, curGazeY: 0, curHover: 0, curPress: 0,
      curLeftContour: [...staticContours.left], curRightContour: [...staticContours.right],
      curSparkle: staticContours.overlay === "sparkle" ? 1 : 0, curError: staticContours.overlay === "error" ? 1 : 0,
      tapImpulseUntil: 0, centerX: 0, centerY: 0, rectMeasuredAt: -Infinity,
    };
  }

  const prev = useRef({ hovered: isHovered, pressed: isPressed, mood, expression, motion });
  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    Object.assign(ctrl, { mood, restingEyes: eyes ?? null, expressionOverride: expression, hovered: isHovered, pressed: isPressed });
    if (eyes === "wink" || expression === "wink") ctrl.winkRight = false;
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    const previous = prev.current;
    if (previous.mood !== mood || previous.expression !== expression || previous.motion !== motion) {
      ctrl.microUntil = ctrl.reactionUntil = ctrl.tapImpulseUntil = 0;
      ctrl.workBeats.length = 0;
      ctrl.nextMicroAt = now + (mood === "idle" && eyes ? 8000 : 800) + nextRandom(ctrl.rng) * 1400;
      ctrl.nodStartAt = ctrl.shakeStartAt = ctrl.blinkStartAt = -1000;
      ctrl.doubleBlinkQueued = false;
      if (motion === "full" && previous.mood !== mood) {
        if (mood === "done") ctrl.nodStartAt = now;
        if (mood === "error") ctrl.shakeStartAt = now;
      }
    }
    if (motion === "full" && !explicitExpression && (mood === "idle" || mood === "working")) {
      const tapped = !previous.pressed && isPressed;
      if (tapped || (!previous.hovered && isHovered)) {
        ctrl.reactionUntil = now + (tapped ? 1000 : 800);
        ctrl.blinkStartAt = -1000;
        ctrl.nextBlinkAt = Math.max(ctrl.nextBlinkAt, ctrl.reactionUntil);
      }
      if (tapped) ctrl.tapImpulseUntil = now + 280;
    }
    prev.current = { hovered: isHovered, pressed: isPressed, mood, expression, motion };
  }, [mood, eyes, expression, explicitExpression, isHovered, isPressed, motion, showCustomImage]);

  // The running director reads the latest pose from ctrl. Only static faces need a redraw here.
  const staticExpression = showCustomImage || motion !== "full" ? activeExpr : null;
  const staticAsking = staticExpression !== null && asking;
  useEffect(() => {
    const ctrl = controllerRef.current!;
    if (staticExpression) {
      const resolved = staticAsking ? WAITING_EYES : contoursForExpression(staticExpression);
      if (ctrl) {
        ctrl.curLeftContour = [...resolved.left];
        ctrl.curRightContour = [...resolved.right];
        ctrl.curSparkle = resolved.overlay === "sparkle" ? 1 : 0;
        ctrl.curError = resolved.overlay === "error" ? 1 : 0;
      }
      const { body, gaze, leftEye, rightEye, leftPath, rightPath, sparkle, error, halo } = elsRef.current;
      if (body) body.style.transform = "none";
      if (gaze) gaze.style.transform = staticExpression === "sideways" ? "translate3d(2px, 0.05px, 0px)" : "none";
      leftPath?.setAttribute("d", contourToPath(resolved.left));
      rightPath?.setAttribute("d", contourToPath(resolved.right));
      for (const [el, active] of [[leftEye, resolved.overlay === "none"], [rightEye, resolved.overlay === "none"], [sparkle, resolved.overlay === "sparkle"], [error, resolved.overlay === "error"]] as const) {
        if (el) {
          el.style.transform = "none";
          el.style.opacity = active ? "1" : "0";
          el.style.removeProperty("--bb-lid-fill");
          el.style.removeProperty("--bb-glint-opacity");
        }
      }
      if (halo) { halo.style.opacity = "0"; halo.style.transform = "scale(1)"; }
      return;
    }
    return onLoaded(import("./avatar-director"), ({ director }) => {
      director.register(ctrl);
      return () => director.unregister(ctrl);
    });
  }, [staticExpression, staticAsking, showCustomImage]);

  const fadeTransition = motion === "off" ? "none" : `opacity 180ms ${EASE}`;
  const willTransform = motion === "full" ? "transform" : undefined;
  const willFade = motion === "full" ? "transform, opacity" : undefined;
  // Automatic dozing uses the Sleepy contour, but the selected Sleepy face keeps its shine.
  const closedLids = sleep !== undefined || activeExpr === "nap";
  const eyeFill = closedLids || activeExpr === "loved" || (customEyes && activeExpr === "happy") ? eyeColor : `url(#${id("eye")})`;
  const hideCatchlight = closedLids || activeExpr === "happy" || activeExpr === "loved";
  // Keep the luminous part low so both reflections sit over a deeper colour.
  const shade = hideCatchlight ? undefined : iris.shade;
  const movingShine = motion === "full" && !hideCatchlight;
  const showStar = asking || activeExpr === "sparkle";

  return (
    <span
      ref={(node) => { elsRef.current.root = node; }}
      aria-hidden="true"
      data-avatar-mood={mood}
      data-avatar-expression={activeExpr}
      data-avatar-auto-work={mood === "working" && !explicitExpression ? "" : undefined}
      data-avatar-shape={bodyShape}
      data-avatar-eye-tone={iris.light ? "light" : "dark"}
      data-avatar-eye-color={eyeColorProp ?? "auto"}
      data-avatar-motion={setting}
      {...pointer.bind}
      className="relative inline-flex shrink-0 select-none items-center justify-center"
      style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0, userSelect: "none", width: size, height: size }}
    >
      <span ref={(node) => { elsRef.current.halo = node; }} aria-hidden="true" style={{ position: "absolute", inset: 0, borderRadius: "36%", pointerEvents: "none", border: `1.5px solid ${dot.color}`, opacity: 0, willChange: willFade }} />
      {showCustomImage && imgSrc ? (
        <img
          src={imgSrc}
          alt="" draggable={false} data-custom-avatar="true"
          onError={() => setFailedSrc(imgSrc)}
          style={{ display: "block", width: size, height: size, borderRadius: "9999px", objectFit: "cover", transform: motion === "full" ? (isPressed ? "scale(0.95)" : isHovered ? "scale(1.04)" : "scale(1)") : "scale(1)", transition: motion === "full" ? `transform 180ms ${EASE}` : "none" }}
        />
      ) : (
        <svg viewBox={bodyShape === "antenna" ? "-2 -4 40 40" : "0 0 36 36"} width={size} height={size} className="block overflow-visible" style={{ display: "block", overflow: "visible" }} shapeRendering="geometricPrecision">
          <defs>
            <radialGradient id={id("body")} cx="32%" cy="22%" r="82%"><stop offset="0%" stopColor={palette.light} /><stop offset="52%" stopColor={palette.mid} /><stop offset="100%" stopColor={palette.dark} /></radialGradient>
            <radialGradient id={id("eye")} cx={shade ? "60%" : "50%"} cy={shade ? "98%" : "70%"} r={shade ? "62%" : "75%"}>
              <stop offset="0%" stopColor={iris.center} />
              <stop offset="55%" stopColor={iris.mid} />
              <stop offset="100%" stopColor={shade ?? iris.edge} />
            </radialGradient>
            <clipPath id={id("shell-clip")}><use href={`#${id("shell")}`} /></clipPath>
            <clipPath id={id("left-clip")}><use href={`#${id("left")}`} /></clipPath>
            <clipPath id={id("right-clip")}><use href={`#${id("right")}`} /></clipPath>
            <linearGradient id={id("sheen")} x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stopColor="#ffffff" stopOpacity="0.34" /><stop offset="100%" stopColor="#ffffff" stopOpacity="0" /></linearGradient>
          </defs>
          <g transform="translate(18 18)">
            <g ref={(node) => { elsRef.current.body = node; }} style={{ willChange: willTransform, transition: motion === "off" ? "none" : undefined }}>
              {bodyShape === "antenna" && <g data-avatar-antenna="true"><path d="M0-12V-19" stroke={palette.light} strokeWidth="1.4" /><circle cy="-19.5" r="2.2" fill={palette.light} style={{ filter: `drop-shadow(0 0 1.2px ${palette.light})` }}>{setting === "full" && <animate attributeName="opacity" values="1;.35;1" dur="1.4s" repeatCount="indefinite" />}</circle></g>}
              <path id={id("shell")} data-avatar-shell={bodyShape} d={BODY_PATHS[bodyShape]} fill={`url(#${id("body")})`} stroke={palette.ring} strokeWidth="1" />
              <ellipse cx="0" cy="-9.5" rx="9.2" ry="4.1" fill={`url(#${id("sheen")})`} clipPath={`url(#${id("shell-clip")})`} />
              <g data-avatar-gaze="" ref={(node) => { elsRef.current.gaze = node; }} style={{ willChange: willTransform, translate: asking ? "0.7px -2.3px" : undefined, filter: iris.glow }}>
                {EYE_SIDES.map(({ side, tx }) => {
                  const contour = motion === "full" ? (side === "left" ? controllerRef.current!.curLeftContour : controllerRef.current!.curRightContour) : staticContours[side];
                  return (
                    <g key={side} transform={`translate(${tx} 1)`}>
                      <g ref={(node) => { elsRef.current[side === "left" ? "leftEye" : "rightEye"] = node; }} style={{ opacity: staticContours.overlay === "none" ? 1 : 0, transition: motion === "full" ? undefined : fadeTransition, willChange: willFade }}>
                        <path id={id(side)} data-avatar-eye={side} data-avatar-eye-rest={contourToPath(staticContours[side])} ref={(node) => { elsRef.current[side === "left" ? "leftPath" : "rightPath"] = node; }} d={contourToPath(contour)} fill={eyeFill}
                          style={movingShine ? { color: iris.base, fill: `var(--bb-lid-fill, ${eyeFill})` } : undefined}
                          stroke={customEyes ? (activeExpr === "loved" ? "none" : iris.rim) : undefined} strokeWidth={customEyes ? "0.35" : undefined} />
                        <g clipPath={`url(#${id(`${side}-clip`)})`} data-avatar-catchlights={side} opacity={hideCatchlight ? 0 : 1}
                          style={movingShine ? { opacity: "var(--bb-glint-opacity, 1)" } : undefined}>
                          <ellipse cx={shade && showStar ? 1.6 : 1.1} cy="-2" rx="1.45" ry="1.6" fill={iris.catchlight} />
                          <circle cx={shade ? -1.65 : -1.3} cy={shade ? 1.15 : 2.4} r={shade ? 1.05 : 0.6} fill={iris.catchlight} stroke={shade} strokeWidth={shade ? 0.65 : undefined} />
                          {showStar && <path data-avatar-attention-star="true" d="M-1-3.2Q-.6-1.6 1-1.2Q-.6-.8-1 .8Q-1.4-.8-3-1.2Q-1.4-1.6-1-3.2Z" transform={shade ? "translate(-0.75 -0.55)" : undefined} fill={iris.catchlight} />}
                        </g>
                      </g>
                    </g>
                  );
                })}
                <g ref={(node) => { elsRef.current.sparkle = node; }} style={{ opacity: staticContours.overlay === "sparkle" ? 1 : 0, transition: motion === "full" ? undefined : fadeTransition, willChange: willFade }}>
                  {EYE_SIDES.map(({ side, tx }) => <path key={side} transform={`translate(${tx} 1)`} d={SPARKLE_D} fill={eyeColor} />)}
                </g>
                <g ref={(node) => { elsRef.current.error = node; }} style={{ filter: customEyes && iris.light ? "drop-shadow(0 0 0.45px #1b181d)" : undefined, opacity: staticContours.overlay === "error" ? 1 : 0, transition: motion === "full" ? undefined : fadeTransition, willChange: willFade }}>
                  <path transform="translate(-5.6 1)" d="M -3.4 -3.2 L 2.4 0 L -3.4 3.2" fill="none" stroke={eyeColor} strokeWidth="1.75" strokeLinecap="round" />
                  <path transform="translate(5.6 1)" d="M 3.4 -3.2 L -2.4 0 L 3.4 3.2" fill="none" stroke={eyeColor} strokeWidth="1.75" strokeLinecap="round" />
                </g>
              </g>
            </g>
          </g>
        </svg>
      )}
      {children}
    </span>
  );
}

export function AgentAvatar({ motionOverride, ...props }: AgentAvatarProps) {
  const hookMotion = useMotionLevel();
  return <BotAvatarView {...props} motion={motionOverride ?? hookMotion} />;
}

const STATIC_ASKER_DOT: AvatarDotInfo = { color: "#94a3b8", label: "Asker", tone: "idle" };
type StaticAskerProps = Pick<AgentAvatarProps, "name" | "lead" | "color" | "eyes" | "shape" | "eyeColor" | "avatar" | "avatarStill" | "colorId" | "size" | "expression">;

export function StaticAskerAvatar({ size = 16, expression = "neutral", ...props }: StaticAskerProps) {
  return <BotAvatarView {...props} dot={STATIC_ASKER_DOT} expression={props.eyes ?? expression} motion="off" size={size} />;
}
