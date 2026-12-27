// Keep both real surfaces mounted during the handoff. Animate the chat inset's
// left margin directly so its right edge, controls and fixed wallpaper stay
// pinned while the centered chat glides smoothly without rebase or end jump.
export function sidebarFold(dock: HTMLElement) {
  const duration = 310
  let running: Animation[] = []
  let panel: HTMLElement | null = null
  let opening = false
  let pinnedInset: HTMLElement | null = null
  let pinnedSlide: Animation | undefined

  function finish() {
    for (const animation of running) {
      animation.onfinish = null
      animation.cancel()
    }
    running = []
    pinnedInset = null
    pinnedSlide?.cancel()
    pinnedSlide = undefined
    if (panel) {
      delete panel.dataset.flFolding
      dock.hidden = opening
      dock.inert = false
      panel = null
    }
  }

  function move(side: HTMLElement, expand: boolean, start?: number) {
    if (panel !== side) finish()
    dock.hidden = false
    const rail = dock.getBoundingClientRect()
    const framed = side.closest("[data-framed]")
    const gap = framed ? rail.left : 8
    const rest = framed ? rail.right + gap : 84
    const dockMargin = start ?? rest
    if (!panel) {
      panel = side
      side.dataset.flFolding = ""
      const box = side.getBoundingClientRect()
      const mask = `inset(${rail.top - box.top}px ${box.right - rail.right}px ${box.bottom - rail.bottom}px ${rail.left - box.left}px round 32px)`
      function play(node: Element, frames: Keyframe[]) {
        const animation = node.animate(frames, { duration, fill: "both" })
        animation.currentTime = expand ? 0 : duration
        running.push(animation)
      }
      const easing = "cubic-bezier(.32,.05,.21,1)"
      play(side, [
        { clipPath: mask, easing },
        { clipPath: "inset(0px 0px 0px 0px round 28px)" },
      ])
      const inset = side.closest("[data-app-shell]")?.querySelector<HTMLElement>('[data-sidebar="inset"]')
      if (inset) {
        if (dockMargin !== rest) pinnedInset = inset
        const expandedMargin = box.right + gap
        if (expandedMargin !== dockMargin) {
          play(inset, [
            { marginLeft: `${dockMargin}px`, easing },
            { marginLeft: `${expandedMargin}px` },
          ])
        }
      }
      // A fading control must not steal a click intended for the other layout.
      play(side, [
        { "--fl-shield": "auto" },
        { "--fl-shield": "auto", offset: .39 },
        { "--fl-shield": "none", offset: .4 },
        { "--fl-shield": "none" },
      ])
      play(dock, [
        { opacity: 1, pointerEvents: "auto" },
        { opacity: 0, offset: .29, pointerEvents: "none" },
        { opacity: 0, pointerEvents: "none" },
      ])
      const content = side.querySelector(':scope > [data-sidebar="sidebar"]')
      if (content) {
        play(content, [
          { opacity: 0 }, { opacity: 0, offset: .29 },
          { opacity: 1, offset: .85 }, { opacity: 1 },
        ])
      }
      const clock = running[0]
      clock.onfinish = () => {
        if (clock.playState === "finished") finish()
      }
    }
    // Reverse on the same timeline, including both halves of the fade.
    opening = expand
    dock.inert = expand
    const time = Number(running[0].currentTime ?? (expand ? 0 : duration))
    if (expand ? time >= duration : time <= 0) return finish()
    // Reversing an opening after the pinned drawer was dismissed now
    // returns to the narrow rail. Start at the current rendered position.
    if (pinnedInset && (!expand || pinnedSlide)) {
      const current = getComputedStyle(pinnedInset).marginLeft
      pinnedSlide?.cancel()
      const end = expand ? side.getBoundingClientRect().right + gap : rest
      pinnedSlide = pinnedInset.animate([{ marginLeft: current }, { marginLeft: end + "px" }],
        { duration: expand ? duration - time : time / 1.15, fill: "both", easing: "ease-out" })
    }
    for (const animation of running) {
      animation.playbackRate = expand ? 1 : -1.15
      animation.play()
    }
  }

  return { move, finish }
}
