import { useMotionLevel } from "./motion";

/** The one mark for live work. An open arc stays distinct from solid and hollow dots when it is still. */
export function WorkingRing({ className = "size-2.5", core }: { className?: string; /** A second status, shown as a dot inside the ring. */ core?: string }) {
  const motion = useMotionLevel();
  return (
    <svg aria-hidden data-working-ring={motion === "full" ? "turning" : "still"} viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.75"
      className={`block shrink-0 ${motion === "full" ? "animate-spin" : ""} ${className}`} style={{ color: "#22a06b", animationDuration: "1.4s" }}>
      <circle cx="5" cy="5" r="4" opacity=".28" />
      {core && <circle cx="5" cy="5" r="2.15" fill={core} stroke="none" />}
      <path d="M5 1a4 4 0 1 1-4 4" strokeLinecap="round" />
    </svg>
  );
}
