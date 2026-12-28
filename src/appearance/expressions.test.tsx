// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountFocus } from "../../plugins/focus-layout/focus";
import { WORK_SIDEWAYS_EYES, BotAvatarView, StaticAskerAvatar, contourToPath, contoursForExpression, defaultExpressionForMood, type AvatarDotInfo, type AvatarExpression } from "./avatar-motion";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("expressions", () => {
  it("supports all eye expressions cleanly with static paths when motion is off", () => {
    const expressions: AvatarExpression[] = [
      "neutral",
      "happy",
      "focused",
      "wide",
      "sleepy",
      "sideways",
      "curious",
      "sparkle",
      "error",
      "wink",
      "nap",
      "loved",
      "oops",
    ];
    expect(defaultExpressionForMood("done")).toBe("happy");
    expect(defaultExpressionForMood("working")).toBe("thinking");
    expect(defaultExpressionForMood("waiting")).toBe("curious");
    expect(defaultExpressionForMood("error")).toBe("error");

    for (const expression of expressions) {
      const { container, unmount } = render(
        <BotAvatarView
          name="Chief"
          lead
          dot={{ color: "#16a34a", label: "Ready", tone: "result" }}
          expression={expression}
          motion="off"
        />,
      );
      const root = container.firstElementChild as HTMLElement;
      expect(root.getAttribute("data-avatar-expression")).toBe(expression);
      const paths = root.querySelectorAll("svg path");
      expect(paths.length).toBeGreaterThanOrEqual(3);
      unmount();
    }
  });

  it.each(["full", "reduced", "off"] as const)("shows open neutral eyes for saved Focused with motion %s", motion => {
    const idle = { tone: "idle", color: "gray", label: "Ready" } as const;
    const { container } = render(<BotAvatarView name="Cleaner" dot={idle} eyes="focused" motion={motion} />);
    const expected = contourToPath(contoursForExpression("neutral").left);
    expect(Array.from(container.querySelectorAll("[data-avatar-eye]"), eye => eye.getAttribute("d"))).toEqual([expected, expected]);
  });

  it("copies open legacy eyes and the working ring into the actual phone Focus dock", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width:767px)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const idle = { tone: "idle", color: "gray", label: "Ready" } as const;
    const work = { tone: "running", color: "green", label: "Working" } as const;
    const asking = { tone: "needsYou", color: "orange", label: "Needs you" } as const;
    render(<main data-app-shell>
      <aside data-sidebar="panel" data-state="closed">
        <div data-sidebar="content"><div data-classic-sidebar>
          <div data-agent="Chief"><BotAvatarView name="Chief" dot={idle} eyes="focused" motion="full" /></div>
          <div data-agent="Builder"><BotAvatarView name="Builder" dot={work} motion="full" /><span data-dot="running" /></div>
          <div data-agent="Reviewer"><BotAvatarView name="Reviewer" dot={asking} motion="full" /></div>
        </div></div>
      </aside>
    </main>);
    const controller = new AbortController();
    const unmount = mountFocus({ signal: controller.signal });
    try {
      const dock = document.getElementById("focus-layout")!;
      const chief = dock.querySelector('[data-bot="Chief"]')!;
      const builder = dock.querySelector('[data-bot="Builder"]')!;
      expect(dock.querySelector('[data-bot="Reviewer"] [data-face-dot="needsYou"]')).not.toBeNull();
      const expected = contourToPath(contoursForExpression("neutral").left);
      expect(Array.from(chief.querySelectorAll("[data-avatar-eye]"), eye => eye.getAttribute("d"))).toEqual([expected, expected]);
      expect(chief.querySelectorAll("[data-fl-blink]")).toHaveLength(2);
      expect(builder.querySelector(".fl-face-ring .fl-ring")).not.toBeNull();
      expect(builder.querySelector("[data-avatar-gaze]")?.hasAttribute("data-fl-work-gaze")).toBe(true);
      const working = contoursForExpression("thinking").left;
      expect(working[13] - working[1]).toBeGreaterThan(10);
      expect(Array.from(builder.querySelectorAll("[data-avatar-eye]"), eye => eye.getAttribute("d"))).toEqual([
        contourToPath(working), contourToPath(working),
      ]);
    } finally {
      controller.abort();
      unmount();
      vi.unstubAllGlobals();
    }
  });

  it("draws seven distinct shells with two direct glossy eyes and no visor", () => {
    const { container, rerender } = render(<StaticAskerAvatar name="Chief" />);
    const paths = new Set<string | null>();
    for (const shape of ["round", "squircle", "capsule", "egg", "ghost", "kitty", "antenna"] as const) {
      rerender(<StaticAskerAvatar name="Chief" shape={shape} />);
      expect(container.firstElementChild?.getAttribute("data-avatar-shape")).toBe(shape);
      paths.add(container.querySelector("[data-avatar-shell]")!.getAttribute("d"));
      expect(container.querySelectorAll("[data-avatar-eye]")).toHaveLength(2);
      expect(container.querySelectorAll("[data-avatar-catchlights] ellipse")).toHaveLength(2);
      expect(container.querySelectorAll("[data-avatar-catchlights] circle")).toHaveLength(2);
      expect(container.querySelector("rect")).toBeNull();
      expect(container.querySelector("[data-avatar-antenna]") !== null).toBe(shape === "antenna");
    }
    expect(paths.size).toBe(7);
  });

  it("keeps active moods ahead of chosen resting expressions and restores them after", () => {
    const dot = { color: "#94a3b8", label: "Free", tone: "idle" } as const;
    const { container, rerender } = render(<BotAvatarView name="Chief" dot={dot} eyes="loved" motion="off" />);
    const eye = () => container.querySelector("[data-avatar-eye='left']")!;
    const lovedPath = eye().getAttribute("d");
    expect(eye().getAttribute("fill")).toBe("#ff4f7b");
    for (const mood of ["working", "waiting", "done", "error"] as const) {
      rerender(<BotAvatarView name="Chief" dot={dot} moodOverride={mood} eyes="loved" motion="off" />);
      expect(container.firstElementChild?.getAttribute("data-avatar-expression")).toBe(defaultExpressionForMood(mood));
      expect(eye().getAttribute("d")).not.toBe(lovedPath);
      expect(container.querySelectorAll("[data-avatar-attention-star]")).toHaveLength(mood === "waiting" ? 2 : 0);
    }
    rerender(<BotAvatarView name="Chief" dot={dot} eyes="loved" motion="off" />);
    expect(eye().getAttribute("d")).toBe(lovedPath);
  });

  it("honours an explicit expression even during work", () => {
    const { container } = render(<BotAvatarView name="Builder" dot={{ color: "green", label: "Working", tone: "running" }} expression="loved" motion="off" />);
    expect(container.firstElementChild?.getAttribute("data-avatar-expression")).toBe("loved");
    expect(container.querySelector("[data-avatar-eye]")?.getAttribute("fill")).toBe("#ff4f7b");
  });

  it.each(["idle", "working"] as const)("plays contour micro-expressions over a saved curious face while %s", async (mood) => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frame = callback; return 1; });
    const { container } = render(<BotAvatarView name="Builder" dot={{ color: "gray", label: "Free", tone: "idle" }} mood={mood} eyes="curious" motion="full" />);
    await vi.dynamicImportSettled();
    const paths = new Set<string>();
    for (let now = 16; now < 30000; now += 16) {
      act(() => frame!(now));
      paths.add(Array.from(container.querySelectorAll("[data-avatar-eye]"), eye => eye.getAttribute("d")).join("|"));
    }
    expect(paths.size).toBeGreaterThan(2);
  });

  it("gives both working faces readable curious and sideways beats within 13 seconds", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frame = callback; return 1; });
    const work = { tone: "running", label: "Working", color: "green" } as const;
    const { container } = render(<>
      <BotAvatarView name="Chief" dot={work} motion="full" />
      <BotAvatarView name="Builder" dot={work} motion="full" />
    </>);
    await vi.dynamicImportSettled();
    const faces = Array.from(container.querySelectorAll("[data-avatar-mood]"));
    const durations = faces.map(() => ({ curious: 0, sideways: 0, thinking: 0 }));
    const coords = (value: string) => value.match(/-?\d+\.\d+/g)!.map(Number);
    const contours = { curious: coords(contourToPath(contoursForExpression("curious").right)),
      sideways: coords(contourToPath(WORK_SIDEWAYS_EYES.right)) };
    let samePathFrames = 0;
    for (let now = 16; now <= 13000; now += 16) {
      frame!(now);
      const paths = faces.map(face => face.querySelector("[data-avatar-eye='right']")!.getAttribute("d"));
      if (paths[0] === paths[1]) samePathFrames++;
      for (const expression of ["curious", "sideways"] as const) {
        paths.forEach((path, index) => {
          if (coords(path!).every((value, i) => Math.abs(value - contours[expression][i]) < 0.025)) {
            durations[index][expression] += 16;
          }
        });
      }
      faces.forEach((face, index) => {
        const gaze = face.querySelector("[data-avatar-eye]")!.parentElement!.parentElement!.parentElement as unknown as SVGGElement;
        const y = Number.parseFloat(gaze.style.transform.split(",")[1] ?? "");
        const points = coords(face.querySelector("[data-avatar-eye='left']")!.getAttribute("d")!);
        if (y < -2.7 && points[13] - points[1] >= 10) durations[index].thinking += 16;
      });
    }
    for (const duration of durations) {
      expect(duration.thinking).toBeGreaterThan(650);
      expect(duration.curious).toBeGreaterThan(650);
      expect(duration.sideways).toBeGreaterThan(650);
    }
    expect(samePathFrames * 16).toBeLessThan(8500);
  });

  it("reacts to the touched working face and clears that reaction when a question or error arrives", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frame = callback; return 1; });
    const work = { tone: "running", label: "Working", color: "green" } as const;
    const waiting = { tone: "needsYou", label: "Needs you", color: "orange" } as const;
    const face = (dot: AvatarDotInfo, pressed = false, expression?: AvatarExpression) => <>
      <BotAvatarView name="Chief" dot={dot} motion="full" pressed={pressed} expression={expression} />
      <BotAvatarView name="Builder" dot={work} motion="full" />
    </>;
    const { container, rerender } = render(face(work));
    await vi.dynamicImportSettled();
    const eyes = () => Array.from(container.querySelectorAll("[data-avatar-eye='right']"), eye => eye.getAttribute("d"));
    const initial = eyes();
    const tick = (ms: number) => { for (let elapsed = 0; elapsed < ms; elapsed += 16) frame!(now += 16); };
    rerender(face(work, true));
    tick(240);
    expect(eyes()[0]).not.toBe(initial[0]);
    expect(eyes()[1]).toBe(initial[1]);
    rerender(face(waiting));
    tick(80);
    expect(container.querySelector('[data-avatar-mood="waiting"] [data-avatar-attention-star]')).not.toBeNull();
    rerender(face({ ...waiting, label: "Send failed" }));
    tick(240);
    expect(container.firstElementChild?.getAttribute("data-avatar-expression")).toBe("error");
    rerender(face(work, true, "loved"));
    tick(400);
    expect(container.firstElementChild?.getAttribute("data-avatar-expression")).toBe("loved");
    expect(eyes()[0]).not.toBe(contourToPath(contoursForExpression("wide").right));
  });

  it("returns a saved wink to the same eye after micro-expressions", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frame = callback; return 1; });
    const { container } = render(<BotAvatarView name="Builder" dot={{ color: "gray", label: "Free", tone: "idle" }} eyes="wink" motion="full" />);
    const eye = (side: string) => container.querySelector(`[data-avatar-eye='${side}']`)!.getAttribute("d")!;
    const left = eye("left"), right = eye("right");
    await vi.dynamicImportSettled();
    let returns = 0, reversed = 0;
    for (let now = 16; now < 60000; now += 16) {
      act(() => frame!(now));
      if (eye("left") === left && eye("right") === right) returns++;
      if (eye("left") === right && eye("right") === left) reversed++;
    }
    expect(returns).toBeGreaterThan(20);
    expect(reversed).toBe(0);
  });

  it("keeps custom avatars and selects the still image when motion is off", () => {
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const { container, rerender } = render(<StaticAskerAvatar name="Chief" shape="kitty" avatar="animated.webp" avatarStill="still.png" />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("still.png");
    expect(container.querySelector("svg")).toBeNull();
    rerender(<BotAvatarView name="Chief" dot={{ color: "gray", label: "Free", tone: "idle" }} avatar="animated.webp" avatarStill="still.png" motion="full" />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("animated.webp");
    expect(raf).not.toHaveBeenCalled();
  });

});

describe("automatic expressions", () => {
  const idle = { color: "gray", tone: "idle", label: "Ready" } as const;
  const work = { color: "green", tone: "running", label: "Working" } as const;
  const result = { color: "blue", tone: "result", label: "New result" } as const;
  const wait = { color: "orange", tone: "needsYou", label: "Needs you" } as const;
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

  afterEach(() => { vi.useRealTimers(); });

  it.each(["off", "reduced", "full"] as const)("sleeps after a pause, wakes and cancels obsolete cues with motion %s", async (motion) => {
    vi.useFakeTimers();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const face = (dot: AvatarDotInfo, successAt?: number) =>
      <BotAvatarView name="Chief" eyes={null} motion={motion} dot={dot} successAt={successAt} />;
    const { container, rerender, unmount } = render(face(idle));
    const root = container.firstElementChild as HTMLElement;
    const expression = () => root.dataset.avatarExpression;
    const path = () => root.querySelector("[data-avatar-eye]")?.getAttribute("d");
    if (motion === "full") await vi.dynamicImportSettled();
    const neutral = path();
    expect(expression()).toBe("neutral");
    advance(30_000);
    expect(expression()).toBe("sleepy");
    advance(20_000);
    expect(expression()).toBe("nap");
    expect(path()).not.toBe(neutral);
    rerender(face(work));
    expect(expression()).toBe("thinking");
    rerender(face(wait));
    expect(expression()).toBe("curious");
    const waitingRight = root.querySelector('[data-avatar-eye="right"]')!.getAttribute("data-avatar-eye-rest");
    expect(waitingRight).not.toBe(contourToPath(contoursForExpression("curious").right));
    const eyeHeight = (side: string) => {
      const points = root.querySelector(`[data-avatar-eye="${side}"]`)!
        .getAttribute("data-avatar-eye-rest")!.match(/-?\d+\.\d+/g)!.map(Number);
      return points[13] - points[1];
    };
    expect(eyeHeight("left") - eyeHeight("right")).toBeGreaterThan(3);
    expect(eyeHeight("right")).toBeGreaterThan(8);
    expect((root.querySelector("[data-avatar-gaze]") as SVGGElement).style.translate).toBe("0.7px -2.3px");
    for (const label of ["Stopped", "Send failed"]) {
      rerender(face({ ...wait, label }));
      expect(expression()).toBe("error");
    }
    rerender(face(work));
    const at = Date.now();
    rerender(face(result, at));
    expect(expression()).toBe(motion === "full" ? "sparkle" : "happy");
    advance(700);
    expect(expression()).toBe("happy");
    rerender(face(work));
    advance(2200);
    expect(expression()).toBe("thinking");
    rerender(face(result, at));
    expect(expression()).toBe("neutral");
    expect(root.getAttribute("aria-hidden")).toBe("true");
    if (motion !== "full") expect(raf).not.toHaveBeenCalled();
    unmount();
  });

  it("keeps a confirmed smile through a visibility switch and clears it for a question", () => {
    vi.useFakeTimers();
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const face = (dot: AvatarDotInfo, successAt?: number) =>
      <BotAvatarView name="Chief" motion="full" dot={dot} successAt={successAt} />;
    const { container, rerender } = render(face(work));
    const expression = () => container.firstElementChild?.getAttribute("data-avatar-expression");
    const visibility = (value: boolean) => act(() => {
      hidden = value;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    visibility(true);
    const at = Date.now();
    rerender(face(result, at));
    expect(expression()).toBe("happy");
    advance(700);
    visibility(false);
    expect(expression()).toBe("happy");
    rerender(face(wait, at));
    expect(expression()).toBe("curious");
    rerender(face(result, at));
    expect(expression()).toBe("neutral");
  });

  it.each([-3000, 1000])("shows a full smile from receipt with a server timestamp offset of %i ms", (offset) => {
    vi.useFakeTimers();
    const { container, rerender } = render(<BotAvatarView name="Chief" motion="off" dot={work} />);
    const expression = () => container.firstElementChild?.getAttribute("data-avatar-expression");
    const at = Date.now() + offset;
    rerender(<BotAvatarView name="Chief" motion="off" dot={result} successAt={at} />);
    expect(expression()).toBe("happy");
    advance(3599);
    expect(expression()).toBe("happy");
    advance(1);
    expect(expression()).toBe("neutral");
  });

  it("never celebrates unread history, an ambiguous stop or an unconfirmed result", () => {
    vi.useFakeTimers();
    const face = (dot: AvatarDotInfo, successAt?: number) =>
      <BotAvatarView name="Builder" motion="off" dot={dot} successAt={successAt} />;
    const { container, rerender } = render(face(result));
    const expression = () => container.firstElementChild?.getAttribute("data-avatar-expression");
    expect(expression()).toBe("neutral");
    rerender(face(work));
    rerender(face(idle));
    expect(expression()).toBe("neutral");
    rerender(face(work));
    rerender(face(result));
    expect(expression()).toBe("neutral");
    rerender(face(result, Date.now() - 60000));
    expect(expression()).toBe("neutral");
    rerender(face(work));
    const at = Date.now();
    rerender(face(idle, at));
    expect(expression()).toBe("happy");
    advance(1200);
    rerender(face(result, at));
    advance(2500);
    expect(expression()).toBe("neutral");
    advance(50_000);
    expect(expression()).toBe("nap");
  });

  it("wakes only the touched bot and never replays a recent result on mount", () => {
    vi.useFakeTimers();
    const at = Date.now();
    const team = (hovered: boolean) => <>
      <BotAvatarView name="Chief" dot={result} successAt={at} motion="off" hovered={hovered} />
      <BotAvatarView name="Builder" dot={idle} motion="off" />
    </>;
    const view = render(team(false));
    const faces = () => Array.from(view.container.querySelectorAll<HTMLElement>("[data-avatar-expression]"), el => el.dataset.avatarExpression);
    expect(faces()).toEqual(["neutral", "neutral"]);
    advance(50_000);
    expect(faces()).toEqual(["nap", "nap"]);
    view.rerender(team(true));
    expect(faces()).toEqual(["neutral", "nap"]);
    view.rerender(team(false));
    advance(50_000);
    expect(faces()).toEqual(["nap", "nap"]);
  });

  it("keeps manual resting eyes and explicit previews stable", () => {
    vi.useFakeTimers();
    const view = render(<BotAvatarView name="Builder" dot={idle} eyes="loved" motion="off" />);
    advance(30000);
    expect(view.container.querySelector('[data-avatar-expression="loved"]')).not.toBeNull();
    view.rerender(<BotAvatarView name="Builder" dot={idle} moodOverride="done" motion="off" />);
    advance(30000);
    expect(view.container.querySelector('[data-avatar-expression="happy"]')).not.toBeNull();
  });
});
