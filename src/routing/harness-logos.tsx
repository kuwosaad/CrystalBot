import type { ReactNode } from "react";

// Original, brand-evocative marks drawn as inline SVG. No third-party artwork.

type Mark = { bg: ReactNode; glyph: ReactNode };

const stroke = { fill: "none", strokeLinecap: "round", strokeLinejoin: "round" } as const;

function Tile({ fill, border }: { fill: string; border?: string }) {
  return <rect x="1" y="1" width="46" height="46" rx="11" fill={fill} stroke={border ?? "rgba(255,255,255,0.14)"} strokeWidth="1" />;
}

const MARKS: Record<string, Mark> = {
  codex: {
    bg: <Tile fill="#0b0b0f" border="rgba(255,255,255,0.28)" />,
    glyph: (
      <g {...stroke} stroke="#fff" strokeWidth="3.4">
        <path d="M15 17l9 7-9 7" />
        <path d="M28 32h8" />
      </g>
    ),
  },
  "claude-code": {
    bg: <Tile fill="#d97757" />,
    glyph: (
      <g {...stroke} stroke="#fff4ec" strokeWidth="3.6">
        <path d="M24 10v28M12 17l24 14M12 31l24-14" />
      </g>
    ),
  },
  pi: {
    bg: <Tile fill="#3b2a6b" />,
    glyph: (
      <g {...stroke} stroke="#e9e2ff" strokeWidth="3.6">
        <path d="M12 16h24" />
        <path d="M18 16v18M30 16v15q0 4 4 4" />
      </g>
    ),
  },
  opencode: {
    bg: <Tile fill="#16181d" border="rgba(255,255,255,0.22)" />,
    glyph: (
      <g {...stroke} stroke="#f2f2f2" strokeWidth="3.4">
        <path d="M18 15L9 24l9 9M30 15l9 9-9 9" />
        <path d="M26 14l-4 20" stroke="#6bb6ff" />
      </g>
    ),
  },
  grok: {
    bg: <Tile fill="#000" border="rgba(255,255,255,0.3)" />,
    glyph: (
      <g {...stroke} stroke="#fff" strokeWidth="3.4">
        <ellipse cx="24" cy="24" rx="12" ry="12" strokeOpacity="0.55" />
        <path d="M14 35L34 13" />
      </g>
    ),
  },
  antigravity: {
    bg: (
      <>
        <defs>
          <linearGradient id="hl-ag" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stopColor="#ea4335" />
            <stop offset="0.35" stopColor="#fbbc04" />
            <stop offset="0.7" stopColor="#34a853" />
            <stop offset="1" stopColor="#4285f4" />
          </linearGradient>
        </defs>
        <Tile fill="url(#hl-ag)" />
      </>
    ),
    glyph: (
      <g {...stroke} stroke="#fff" strokeWidth="4">
        <path d="M24 36V13M14 22l10-10 10 10" />
      </g>
    ),
  },
  hermes: {
    bg: <Tile fill="#c9a24b" />,
    glyph: (
      <g {...stroke} stroke="#2a1d05" strokeWidth="3.2">
        <path d="M14 33c6 0 9-3 11-8l3-8" />
        <path d="M24 19c4-5 9-6 14-5-1 5-5 8-10 8" />
        <path d="M24 25c4-3 8-3 12-1" />
      </g>
    ),
  },
  omp: {
    bg: <Tile fill="#0f766e" />,
    glyph: (
      <text x="24" y="31" textAnchor="middle" fontSize="19" fontWeight="800" fill="#e6fffb" fontFamily="ui-sans-serif, system-ui, sans-serif" letterSpacing="-0.5">
        omp
      </text>
    ),
  },
  fx: {
    bg: <Tile fill="#1d2433" border="rgba(255,255,255,0.2)" />,
    glyph: (
      <text x="24" y="32" textAnchor="middle" fontSize="23" fontStyle="italic" fontWeight="700" fill="#ffd166" fontFamily="Georgia, 'Times New Roman', serif">
        fx
      </text>
    ),
  },
};

const ID_TO_MARK: Record<string, { mark: string; gemini?: boolean }> = {
  codex: { mark: "codex" },
  "claude-code": { mark: "claude-code" },
  pi: { mark: "pi" },
  "acp-opencode": { mark: "opencode" },
  opencode: { mark: "opencode" },
  "acp-grok": { mark: "grok" },
  "acp-antigravity": { mark: "antigravity" },
  "acp-antigravity-acp": { mark: "antigravity" },
  "acp-claude-gemini": { mark: "claude-code", gemini: true },
  "acp-codex-gemini": { mark: "codex", gemini: true },
  omp: { mark: "omp" },
  hermes: { mark: "hermes" },
  "hermes-agent": { mark: "hermes" },
  fx: { mark: "fx" },
};

const LABEL_TO_MARK: Record<string, { mark: string; gemini?: boolean }> = {
  codex: { mark: "codex" },
  "claude code": { mark: "claude-code" },
  pi: { mark: "pi" },
  opencode: { mark: "opencode" },
  "grok build": { mark: "grok" },
  grok: { mark: "grok" },
  antigravity: { mark: "antigravity" },
  "google antigravity": { mark: "antigravity" },
  "claude code (gemini)": { mark: "claude-code", gemini: true },
  "codex (gemini)": { mark: "codex", gemini: true },
  omp: { mark: "omp" },
  "hermes agent": { mark: "hermes" },
  hermes: { mark: "hermes" },
  fx: { mark: "fx" },
};

export const KNOWN_HARNESS_MARKS = Object.keys(MARKS);

function resolve(id: string, label: string) {
  return ID_TO_MARK[id.toLowerCase()] ?? LABEL_TO_MARK[label.trim().toLowerCase()];
}

function GeminiBadge() {
  return (
    <g data-testid="gemini-badge" transform="translate(30 30)">
      <circle cx="9" cy="9" r="9" fill="#0b1020" stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
      <path d="M9 2.5C9.6 6 12 8.4 15.5 9 12 9.6 9.6 12 9 15.5 8.4 12 6 9.6 2.5 9 6 8.4 8.4 6 9 2.5z" fill="#8ab4ff" />
    </g>
  );
}

export function HarnessLogo({ id, label, className }: { id: string; label: string; className?: string }) {
  const hit = resolve(id, label);
  const mark = hit ? MARKS[hit.mark] : undefined;
  const cls = className ?? "h-10 w-10";
  if (!mark) {
    const letter = (label.trim()[0] ?? id.trim()[0] ?? "?").toUpperCase();
    return (
      <svg viewBox="0 0 48 48" className={cls} aria-hidden="true" focusable="false" data-harness-mark="monogram">
        <Tile fill="#2a2d36" />
        <text x="24" y="32" textAnchor="middle" fontSize="22" fontWeight="700" fill="#cfd3de" fontFamily="ui-sans-serif, system-ui, sans-serif">
          {letter}
        </text>
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 48" className={cls} aria-hidden="true" focusable="false" data-harness-mark={hit!.mark}>
      {mark.bg}
      {mark.glyph}
      {hit!.gemini ? <GeminiBadge /> : null}
    </svg>
  );
}
