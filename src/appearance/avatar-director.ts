import {
  contourToPath, contoursForExpression, defaultExpressionForMood, nextRandom, WAITING_EYES, WORK_SIDEWAYS_EYES,
  type AvatarController, type EyeContour, type EyePose, type MicroAction,
} from "./avatar-motion";

const WORK_BEATS = ["thinkRoll", "curious", "sideways"] as const;
const IDLE_BEATS = ["curious", "sideways", "wink"] as const;

function nextWorkBeat(ctrl: AvatarController): MicroAction {
  if (ctrl.workBeats.length === 0) ctrl.workBeats.push(...WORK_BEATS);
  const index = Math.floor(nextRandom(ctrl.rng) * ctrl.workBeats.length);
  return ctrl.workBeats.splice(index, 1)[0];
}

const POINTER_IDLE_MS = 2400;
const RECT_CACHE_MS = 450;

function computeBreath(ctrl: AvatarController, seconds: number, napping: boolean): [number, number] {
  if (napping) {
    const wave = Math.sin((seconds * Math.PI * 2) / (ctrl.breathPeriod * 1.45) + ctrl.phase);
    return [wave * 0.5 + 0.4, 0.992 + wave * 0.016];
  }
  const period = ctrl.mood === "error" ? ctrl.breathPeriod * 1.25 : ctrl.breathPeriod;
  const wave = Math.sin((seconds * Math.PI * 2) / period + ctrl.phase);
  if (ctrl.mood === "waiting") {
    const pulse = Math.pow(Math.max(0, Math.sin(seconds * 1.65 + ctrl.phase)), 6);
    return [wave * 0.65 - pulse * 0.95, 1 + wave * 0.014 + pulse * 0.02];
  }
  if (ctrl.mood === "error") return [wave * 0.3, 1 + wave * 0.006];
  if (ctrl.mood === "done") return [wave * 0.7 - 0.35, 1.015 + wave * 0.014];
  return [wave * 0.8, 1 + wave * 0.014];
}

function resolveTargetPose(ctrl: AvatarController, activeMicro: MicroAction): EyePose {
  if (ctrl.expressionOverride) return contoursForExpression(ctrl.expressionOverride, ctrl.winkRight);
  if (ctrl.mood === "waiting") return WAITING_EYES;
  if (ctrl.mood === "working" && activeMicro === "sideways") return WORK_SIDEWAYS_EYES;
  if (activeMicro === "wink" || activeMicro === "curious" || activeMicro === "sideways") {
    return contoursForExpression(activeMicro, ctrl.winkRight);
  }
  return contoursForExpression(defaultExpressionForMood(ctrl.mood, ctrl.restingEyes), ctrl.winkRight);
}

// The director can close an eye without changing the resting expression.
function paintLid(eye: SVGGElement, contour: EyeContour, blink: number) {
  // Only the animated contour knows when a blink or waking lid is still closed.
  const opening = (contour[13] - contour[1]) * blink;
  const closed = opening < 4;
  if (closed === (eye.style.getPropertyValue("--bb-lid-fill") !== "")) return;
  eye.style.setProperty("--bb-lid-fill", closed ? "currentColor" : "");
  eye.style.setProperty("--bb-glint-opacity", closed ? "0" : "");
}

class AvatarDirector {
  private controllers = new Set<AvatarController>();
  private rafId: number | null = null;
  private lastTick = 0;
  private pointerX = 0;
  private pointerY = 0;
  private pointerMovedAt = -Infinity;

  private onPointerMove = (event: PointerEvent) => {
    if (event.pointerType && event.pointerType !== "mouse") return;
    this.pointerX = event.clientX;
    this.pointerY = event.clientY;
    this.pointerMovedAt = performance.now();
  };

  register(controller: AvatarController) {
    this.controllers.add(controller);
    if (this.controllers.size === 1) window.addEventListener("pointermove", this.onPointerMove, { passive: true });
    this.startLoop();
  }

  unregister(controller: AvatarController) {
    this.controllers.delete(controller);
    if (this.controllers.size === 0) {
      this.stopLoop();
      window.removeEventListener("pointermove", this.onPointerMove);
    }
  }

  private startLoop() {
    if (this.rafId !== null || typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return;
    this.lastTick = performance.now();
    const tick = (now: number) => {
      if (this.controllers.size === 0) { this.rafId = null; return; }
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTick) / 1000));
      this.lastTick = now;
      this.stepAll(now, dt);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopLoop() {
    if (this.rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  private stepAll(now: number, dt: number) {
    const pointerActive = now - this.pointerMovedAt < POINTER_IDLE_MS;
    const smooth = (rate: number) => 1 - Math.exp(-rate * dt);

    for (const ctrl of this.controllers) {
      const { root, body, gaze, leftEye, rightEye, leftPath, rightPath, sparkle, error, halo } = ctrl.els;
      if (!body || !gaze || !leftEye || !rightEye || !leftPath || !rightPath) continue;
      if (root?.closest('[data-sidebar="panel"][data-state="closed"]')) continue;

      const seconds = now / 1000;
      if (root && now - ctrl.rectMeasuredAt > RECT_CACHE_MS) {
        const rect = root.getBoundingClientRect();
        ctrl.centerX = rect.left + rect.width / 2;
        ctrl.centerY = rect.top + rect.height / 2;
        ctrl.rectMeasuredAt = now;
      }

      ctrl.curHover += ((ctrl.hovered ? 1 : 0) - ctrl.curHover) * smooth(14);
      ctrl.curPress += ((ctrl.pressed ? 1 : 0) - ctrl.curPress) * smooth(24);

      const reacting = !ctrl.expressionOverride && now < ctrl.reactionUntil;
      const working = ctrl.mood === "working";
      if (!reacting && !ctrl.expressionOverride && (working || ctrl.mood === "idle") && now >= ctrl.nextMicroAt) {
        const action = working ? nextWorkBeat(ctrl) : IDLE_BEATS[Math.floor(nextRandom(ctrl.rng) * IDLE_BEATS.length)];
        ctrl.microAction = action;
        if (action === "wink" && ctrl.restingEyes !== "wink") ctrl.winkRight = nextRandom(ctrl.rng) > 0.5;
        if (action === "sideways") {
          ctrl.targetOffsetX = (nextRandom(ctrl.rng) > 0.5 ? 1 : -1) * (working ? 3.8 : 2.6);
        }
        ctrl.microUntil = now + (working ? 1550 + nextRandom(ctrl.rng) * 350 : action === "wink" ? 500 : 1100);
        // Give every work beat time to settle, then leave space before the next one.
        const gap = working && ctrl.workBeats.length > 0 ? 2000 : ctrl.mood === "idle" && ctrl.restingEyes ? 9000 : 4700;
        ctrl.nextMicroAt = ctrl.microUntil + gap + nextRandom(ctrl.rng) * (working ? 1200 : 4500);
      }
      const activeMicro: MicroAction = !reacting && !ctrl.expressionOverride && now < ctrl.microUntil ? ctrl.microAction : "none";

      let tapLift = 0;
      let bodyScaleX = 1;
      let bodyScaleY = 1;
      let bodyX = 0;
      let bodyRot = 0;
      if (now < ctrl.tapImpulseUntil) {
        const wave = Math.sin((1 - (ctrl.tapImpulseUntil - now) / 280) * Math.PI);
        tapLift = -wave * 1.15;
        bodyScaleX += wave * 0.04;
        bodyScaleY += wave * 0.06;
      }
      const nodElapsed = now - ctrl.nodStartAt;
      if (nodElapsed >= 0 && nodElapsed < 480) {
        const progress = nodElapsed / 480;
        const dip = Math.sin(progress * Math.PI * 2) * Math.exp(-progress * 2.2);
        tapLift += dip * 2.1;
        bodyScaleX += dip * 0.075;
        bodyScaleY -= dip * 0.08;
      }
      const shakeElapsed = now - ctrl.shakeStartAt;
      if (shakeElapsed >= 0 && shakeElapsed < 380) {
        const progress = shakeElapsed / 380;
        const osc = Math.sin(progress * Math.PI * 4) * (1 - progress);
        bodyX += osc * 1.55;
        bodyRot += osc * 2.4;
      }
      if (activeMicro === "wink" || ctrl.expressionOverride === "wink") bodyRot += ctrl.winkRight ? -2.8 : 2.8;
      if (ctrl.mood === "idle" && (ctrl.restingEyes === "curious" || ctrl.expressionOverride === "curious")) {
        bodyRot += Math.sin((seconds * Math.PI * 2) / 3) * 5 - 3;
      }

      const [floatY, breathScale] = computeBreath(ctrl, seconds, ctrl.expressionOverride === "nap");
      const bodyY = floatY - ctrl.curHover * 0.9 + ctrl.curPress * 0.75 + tapLift;
      const hoverScale = breathScale + ctrl.curHover * 0.055 - ctrl.curPress * 0.085;
      body.style.transform = `translate3d(${bodyX.toFixed(3)}px, ${bodyY.toFixed(3)}px, 0px) rotate(${bodyRot.toFixed(2)}deg) scale(${(hoverScale * bodyScaleX).toFixed(4)}, ${(hoverScale * bodyScaleY).toFixed(4)})`;

      let targetGazeX = 0;
      let targetGazeY = 0;
      if (ctrl.expressionOverride === "sideways") {
        targetGazeX = 2.0;
        targetGazeY = 0.05;
      } else if (ctrl.expressionOverride === "nap") {
        targetGazeY = 0.5;
      } else if (activeMicro === "thinkRoll") {
        targetGazeY = -3.4;
      } else if (activeMicro === "curious") {
        targetGazeY = -0.5;
      } else if (activeMicro === "sideways") {
        targetGazeX = ctrl.targetOffsetX;
      } else if (pointerActive && (reacting || (ctrl.mood === "idle" && activeMicro === "none")) && !ctrl.expressionOverride) {
        const dx = this.pointerX - ctrl.centerX;
        const dy = this.pointerY - ctrl.centerY;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) {
          const factor = Math.min(1, dist / 190);
          const angle = Math.atan2(dy, dx);
          targetGazeX = Math.cos(angle) * 2.05 * factor;
          targetGazeY = Math.sin(angle) * 1.45 * factor;
        }
      } else if (ctrl.mood === "waiting") {
        targetGazeX = Math.sin(seconds * 0.75 + ctrl.phase) * 0.55;
      } else if (ctrl.mood === "error") {
        targetGazeY = 0.45;
      } else if (ctrl.mood === "done") {
        targetGazeY = -0.35;
      }

      const gazeSmooth = smooth(reacting ? 12 : 8);
      ctrl.curGazeX += (targetGazeX - ctrl.curGazeX) * gazeSmooth;
      ctrl.curGazeY += (targetGazeY - ctrl.curGazeY) * gazeSmooth;
      gaze.style.transform = `translate3d(${ctrl.curGazeX.toFixed(3)}px, ${ctrl.curGazeY.toFixed(3)}px, 0px)`;

      const pose = reacting ? contoursForExpression("wide") : resolveTargetPose(ctrl, activeMicro);
      let blinkFactor = 1;
      const canBlink = !reacting && pose.overlay === "none" && ctrl.expressionOverride !== "nap" && ctrl.expressionOverride !== "sleepy" && ctrl.expressionOverride !== "happy" && ctrl.mood !== "done" && activeMicro !== "wink";
      if (canBlink) {
        if (now >= ctrl.nextBlinkAt) {
          ctrl.blinkStartAt = now;
          const gap = () => (ctrl.mood === "working" ? 3600 : 2500) + nextRandom(ctrl.rng) * (ctrl.mood === "working" ? 3400 : 3300);
          if (ctrl.doubleBlinkQueued) {
            ctrl.doubleBlinkQueued = false; ctrl.blinkDuration = 195; ctrl.nextBlinkAt = now + gap();
          } else {
            const roll = nextRandom(ctrl.rng);
            if (roll < 0.18) { ctrl.blinkDuration = 195; ctrl.doubleBlinkQueued = true; ctrl.nextBlinkAt = now + 310; }
            else if (roll < 0.34) { ctrl.blinkDuration = 430; ctrl.nextBlinkAt = now + 3000 + nextRandom(ctrl.rng) * 3400; }
            else { ctrl.blinkDuration = 205; ctrl.nextBlinkAt = now + gap(); }
          }
        }
        const elapsed = now - ctrl.blinkStartAt;
        if (elapsed >= 0 && elapsed < ctrl.blinkDuration) {
          const closeEnd = ctrl.blinkDuration * 0.34, holdEnd = ctrl.blinkDuration * 0.48;
          blinkFactor = elapsed < closeEnd ? 1 - 0.92 * ((elapsed / closeEnd) ** 2)
            : elapsed < holdEnd ? 0.08
              : 0.08 + 0.92 * (1 - Math.pow(1 - (elapsed - holdEnd) / (ctrl.blinkDuration - holdEnd), 3));
        }
      }

      const morphAlpha = smooth(13);
      for (let index = 0; index < 24; index += 1) {
        ctrl.curLeftContour[index] += (pose.left[index] - ctrl.curLeftContour[index]) * morphAlpha;
        ctrl.curRightContour[index] += (pose.right[index] - ctrl.curRightContour[index]) * morphAlpha;
      }
      leftPath.setAttribute("d", contourToPath(ctrl.curLeftContour));
      rightPath.setAttribute("d", contourToPath(ctrl.curRightContour));

      const attentionScale = (ctrl.mood === "waiting" || (ctrl.mood === "idle" && ctrl.restingEyes === "sparkle")) ? 1 + Math.sin(seconds * Math.PI * 2 + ctrl.phase) * 0.075 : 1;
      const loveScale = ctrl.mood === "idle" && (ctrl.restingEyes === "loved" || ctrl.expressionOverride === "loved") ? 1 + Math.pow(Math.max(0, Math.sin(seconds * Math.PI * 2.2 + ctrl.phase)), 3) * 0.12 : 1;
      const perk = (1 + ctrl.curHover * 0.07) * attentionScale * loveScale;
      const eyeTransform = `scale(${perk.toFixed(4)}, ${Math.max(0.07, perk * blinkFactor).toFixed(4)})`;
      const baseOpacity = pose.overlay === "none" ? "1" : "0";
      for (const eye of [leftEye, rightEye]) { eye.style.transform = eyeTransform; eye.style.opacity = baseOpacity; }

      paintLid(leftEye, ctrl.curLeftContour, blinkFactor);
      paintLid(rightEye, ctrl.curRightContour, blinkFactor);

      ctrl.curSparkle += ((pose.overlay === "sparkle" ? 1 : 0) - ctrl.curSparkle) * smooth(14);
      ctrl.curError += ((pose.overlay === "error" ? 1 : 0) - ctrl.curError) * smooth(14);
      if (sparkle) {
        const scale = (0.45 + 0.55 * ctrl.curSparkle) * (1 + Math.sin(seconds * 8.5 + ctrl.phase) * 0.06);
        sparkle.style.opacity = ctrl.curSparkle.toFixed(3);
        sparkle.style.transform = `scale(${scale.toFixed(4)}) rotate(${((1 - ctrl.curSparkle) * -28).toFixed(2)}deg)`;
      }
      if (error) {
        error.style.opacity = ctrl.curError.toFixed(3);
        error.style.transform = `scale(${(0.55 + 0.45 * ctrl.curError).toFixed(4)})`;
      }
      if (halo) {
        if (ctrl.mood === "waiting" && !ctrl.expressionOverride) {
          const easeOut = 1 - Math.pow(1 - ((seconds * 0.48 + ctrl.phase * 0.2) % 1), 2.2);
          halo.style.transform = `scale(${(1 + easeOut * 0.34).toFixed(3)})`;
          halo.style.opacity = ((1 - easeOut) * 0.42).toFixed(3);
        } else {
          halo.style.opacity = "0"; halo.style.transform = "scale(1)";
        }
      }
    }
  }
}

export const director = new AvatarDirector();
