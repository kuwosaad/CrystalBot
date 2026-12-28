import { focusPreferenceAttribute, focusPreferenceEvent, focusPreferenceStorage } from "./preference"
import { type Chat, chatDetails, groupChats, helperSummary, isExpanded, isWorking } from "./history"
import { sidebarFold } from "./fold"
import { styles } from "./style"

// Team pauses its SVG director inside a closed phone drawer. Its expression
// still changes. Older Team versions did not expose static eye outlines.
const phoneLids = new Map([
  ["neutral", "M 0.00 -5.20 C 2.04 -5.20 3.70 -2.87 3.70 0.00 C 3.70 2.87 2.04 5.20 0.00 5.20 C -2.04 5.20 -3.70 2.87 -3.70 0.00 C -3.70 -2.87 -2.04 -5.20 0.00 -5.20 Z"],
  ["sleepy", "M 0.00 -0.38 C 2.33 -0.38 3.38 0.22 3.38 1.35 C 3.38 3.00 2.03 4.13 0.00 4.13 C -2.03 4.13 -3.38 3.00 -3.38 1.35 C -3.38 0.22 -2.33 -0.38 0.00 -0.38 Z"],
  ["nap", "M 0.00 1.42 C 2.03 1.42 3.38 0.38 3.53 0.83 C 3.60 1.50 2.10 2.63 0.00 2.63 C -2.10 2.63 -3.60 1.50 -3.53 0.83 C -3.38 0.38 -2.03 1.42 0.00 1.42 Z"],
  ["wide", "M 0.00 -6.10 C 2.35 -6.10 4.25 -3.41 4.25 -0.10 C 4.25 3.21 2.35 5.90 0.00 5.90 C -2.35 5.90 -4.25 3.21 -4.25 -0.10 C -4.25 -3.41 -2.35 -6.10 0.00 -6.10 Z"],
  ["happy", "M 0.00 -3.68 C 2.63 -3.68 3.97 -0.83 3.82 1.13 C 3.68 2.17 2.10 0.08 0.00 -0.68 C -2.10 0.08 -3.68 2.17 -3.82 1.13 C -3.97 -0.83 -2.63 -3.68 0.00 -3.68 Z"],
])

const paths = {
  pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7",
  plus: "M12 5v14M5 12h14",
  down: "M6 9l6 6 6-6",
  expand: "M9 5l7 7-7 7",
  collapse: "M15 5l-7 7 7 7",
  more: "M4 12h1m6 0h1m6 0h1",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6",
  close: "M5 5l14 14M5 19 19 5",
}
function icon(name: keyof typeof paths) {
  return (
    '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[name] +
    '"/></svg>'
  )
}
function button(label: string, action: (event: MouseEvent) => void, graphic?: keyof typeof paths) {
  const el = document.createElement("button")
  el.type = "button"
  el.title = el.ariaLabel = label
  if (graphic) el.innerHTML = icon(graphic)
  else el.textContent = label
  el.onclick = action
  return el
}
function block(className: string, text = "") {
  const el = document.createElement("div")
  el.className = className
  if (text) el.textContent = text
  return el
}
// Redrawing the drawer replaces its marks. Join the turn already in progress.
function turnRing(el: HTMLElement, needsYou = false, hasResult = false) {
  el.classList.add("fl-ring")
  el.classList.toggle("fl-ask", needsYou)
  el.classList.toggle("fl-result", hasResult && !needsYou)
  el.style.animationDelay = -(Date.now() % 1400) + "ms"
  return el
}
const find = (selector: string, scope: ParentNode = document) => scope.querySelector<HTMLElement>(selector)
const primaryAction = (row: HTMLElement) =>
  find(":scope > a, :scope > div > a", row) || find("a", row)
const isDisabled = (el: HTMLElement) =>
  el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true"
const agents = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll<HTMLElement>("[data-classic-sidebar] [data-agent]"))

const dockLimit = 4
const recentKey =
  "focus-layout:recent-bots:v1"

function recentBots(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(recentKey) ?? "[]")
    if (Array.isArray(saved)) return saved.filter(name => typeof name === "string").slice(0, dockLimit)
  } catch {
    // Storage is optional. Keep tracking visits for this session.
  }
  return []
}

export function mountFocus({ signal }: { signal: AbortSignal }) {
  let recent = recentBots()
  const css = document.createElement("style")
  css.textContent = styles
  document.head.append(css)
  const root = document.createElement("div")
  root.id = "focus-layout"
  const dock = document.createElement("nav")
  dock.ariaLabel = "Focus"
  const bots = document.createElement("div")
  bots.className = "fl-bots"
  const drawer = document.createElement("section")
  drawer.hidden = true
  drawer.id = "focus-bot-threads"
  const botHint = document.createElement("span")
  botHint.id = "focus-bot-hint"
  botHint.hidden = true
  botHint.textContent = "Press Enter for latest chat. Press Right Arrow for threads."
  const resultHint = botHint.cloneNode() as HTMLSpanElement
  resultHint.id = "focus-result-hint"
  resultHint.textContent = "Press Enter for the new result. Press Right Arrow for threads."
  root.append(dock, drawer, botHint, resultHint)
  document.body.append(root)
  const mobile = matchMedia("(max-width:767px)")
  const fold = sidebarFold(dock)
  // BB translates the chat first and publishes data-state only on settle.
  // Match its live edge instead of playing a second reveal afterwards.
  const phoneSlide = new MutationObserver(syncPhoneSlide)
  let inset: HTMLElement | null = null
  function syncPhoneSlide() {
    const offset = inset?.style.translate
    dock.toggleAttribute("data-fl-sliding", !!offset && parseFloat(offset) > 0)
    shell?.toggleAttribute("data-fl-drag", !!offset && inset?.style.transition === "none")
    if (offset && offset !== "none") shell?.style.setProperty("--fl-offset", offset.split(" ")[0])
    else shell?.style.removeProperty("--fl-offset")
  }
  function watchSlide(next: HTMLElement | null) {
    if (next === inset) return
    phoneSlide.disconnect()
    shell?.removeAttribute("data-fl-return")
    inset = next
    if (inset) phoneSlide.observe(inset, { attributes: true, attributeFilter: ["style"] })
    syncPhoneSlide()
  }
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")
  const resetFold = () => {
    watchSlide(null)
    fold.finish()
    shell?.removeAttribute("data-fl-motion")
    shell?.removeAttribute("data-fl-mode")
  }
  function savedFocus() {
    try { return localStorage.getItem(focusPreferenceStorage) !== "off" }
    catch { return true }
  }
  let focused = savedFocus(),
    expanded = false,
    pinned = false,
    keyboardDrawer = false
  let shell: HTMLElement | null = null,
    agent: HTMLElement | null = null,
    openedPicker: HTMLElement | null = null
  let timer = 0,
    frame = 0
  const collapse = button("Collapse sidebar", collapseSidebar, "collapse")
  collapse.dataset.focusSwitch = ""
  const caption = document.createTextNode("Collapse")
  collapse.append(caption)
  const drawerHasKeyboardFocus = () => {
    if (keyboardDrawer && drawer.contains(document.activeElement)) return true
    try {
      return !!drawer.querySelector(":focus-visible")
    } catch {
      return false
    }
  }
  const focusDrawer = () => {
    const target = find(".fl-rows button:not([disabled],[hidden]), .fl-new:not([disabled],[hidden])", drawer) || find("button:not([disabled])", drawer)
    target?.focus({ preventScroll: true })
  }
  const controls = document.createElement("div")
  controls.dataset.flControls = ""
  controls.append(collapse)
  let probingHiddenSlot = false
  let collapseFocused = false
  let returningToDock = false
  document.addEventListener("focusin", event => {
    collapseFocused = event.target === collapse
  }, { signal })

  function removeControls() {
    collapseFocused = returningToDock = false
    controls.remove()
    collapse.remove()
  }

  function placeCollapse(content: HTMLElement, opening: boolean) {
    // Removing a focused subtree can leave focus on body without a blur event.
    const restore = document.activeElement === collapse ||
      (collapseFocused && !collapse.isConnected && document.activeElement === document.body)
    const slot = find("[data-simple-tools] > [data-sidebar-collapse-slot]", content)
    let compact = false
    if (slot && !slot.closest('[hidden],[inert],[aria-hidden="true"]')) {
      // :empty can hide the slot, and the fold briefly fades the whole panel.
      if (collapse.parentElement !== slot) slot.append(collapse)
      compact = collapse.checkVisibility({
        checkVisibilityCSS: true,
        checkOpacity: !content.closest("[data-fl-folding]"),
      })
    }
    probingHiddenSlot = !!slot && !compact
    if (compact) {
      caption.remove()
      controls.remove()
    } else {
      if (mobile.matches) return removeControls()
      if (!caption.parentNode) collapse.append(caption)
      if (collapse.parentElement !== controls) controls.append(collapse)
      if (controls.parentElement !== content) content.prepend(controls)
    }
    if ((opening || restore) && document.activeElement !== collapse) collapse.focus({ preventScroll: true })
  }

  const trigger = () => find('[data-sidebar="trigger"]', shell || document)
  const panel = () => find('[data-sidebar="panel"]', shell || document)
  const isAvailable = () => {
    const host = shell?.isConnected ? shell : find("[data-app-shell]")
    const side = find('[data-sidebar="panel"]', host || document)
    const content = side && find('[data-sidebar="content"]', side)
    return !!(host && content && find("[data-classic-sidebar]", content))
  }
  function clearSearch() {
    const side = panel()
    if (side) find('[data-simple-tools] [aria-label="Clear search"]', side)?.click()
  }
  function collapseSidebar() {
    if (mobile.matches) {
      // BB owns the phone slide. Return focus only once its state settles.
      returningToDock = true
      trigger()?.click()
      return
    }
    clearSearch()
    expanded = false
    sync()
    expandButton.focus({ preventScroll: true })
  }
  function hide() {
    clearTimeout(timer)
    // A result that arrived while a history was open can take its place now.
    if (agent) schedule()
    if (openedPicker?.isConnected && openedPicker.ariaExpanded === "true") openedPicker.click()
    openedPicker = null
    const opener = find('[aria-expanded="true"]', bots)
    agent = null
    pressed = null
    refreshRows = () => {}
    if (drawer.contains(document.activeElement) && opener?.isConnected) opener.focus({ preventScroll: true })
    if (opener) opener.ariaExpanded = "false"
    pinned = false
    keyboardDrawer = false
    drawer.removeAttribute("data-pinned")
    drawer.hidden = true
    drawer.replaceChildren()
  }
  function toggle(on: boolean, moveFocus = true) {
    try { localStorage.setItem(focusPreferenceStorage, on ? "on" : "off") } catch {}
    root.setAttribute(focusPreferenceAttribute, String(on))
    hide()
    clearSearch()
    focused = on
    expanded = false
    if (mobile.matches && panel()?.dataset.state === "open") trigger()?.click()
    sync()
    if (moveFocus && !mobile.matches) {
      const next = on
        ? find('[aria-current="page"]', bots) || expandButton
        : find('[data-classic-sidebar] [aria-current="page"]', panel() || document) ||
          sidebarControl("[data-simple-tools] input") ||
          trigger()
      next?.focus({ preventScroll: true })
    }
  }
  function expand() {
    // Capture the pinned gutter before hide() clears the drawer.
    const start = pinned ? shell?.querySelector('[data-sidebar="inset"]')?.getBoundingClientRect().left : undefined
    hide()
    const side = panel()
    if (!side) return
    expanded = true
    if (mobile.matches ? side.dataset.state !== "open" : side.parentElement?.dataset.state === "collapsed")
      trigger()?.click()
    sync(start)
  }
  const sidebarControl = (selector: string) => panel()?.querySelector<HTMLElement>(selector)
  const search = () => {
    hide()
    if (expanded) sidebarControl("[data-simple-tools] input")?.focus()
    else sidebarControl("[data-simple-tools]")?.dispatchEvent(new Event("focus-layout:search"))
  }
  const usagePage = () => find('[data-nav-rail-item="usage-page/usage"] :is(button,a)')
  const tracker = () => sidebarControl(".usage-tracker-sidebar__summary") ||
    sidebarControl('button[aria-label^="Agent usage overview"]')
  const stock = () => sidebarControl('button[aria-label="Provider usage"]')
  let usage: HTMLElement | null = null
  let usagePanel: HTMLElement | null = null
  let stockFrame = 0
  function dismissUsage() {
    cancelAnimationFrame(stockFrame)
    stockFrame = 0
    const host = usage
    if (!host) return
    usage = null
    host.removeEventListener("toggle", usageToggled)
    if (host.matches(":popover-open")) host.hidePopover()
    host.removeAttribute("popover")
    delete host.dataset.flUsage
    if (usagePanel && usagePanel.dataset.state === "closed") usagePanel.inert = true
    usagePanel = null
    const control = host.matches("section") ? stock() : find('button[aria-expanded="true"]', host)
    if (control?.ariaExpanded === "true") control.click()
  }
  function usageToggled() {
    if (usage && !usage.matches(":popover-open")) dismissUsage()
  }
  function showUsage(host: HTMLElement) {
    // BB keeps the closed phone drawer inert. Its disclosure stays mounted
    // inside it even in the top layer. Keep every other branch hidden.
    const side = panel()
    if (side?.inert && side.dataset.state === "closed") {
      usagePanel = side
      side.inert = false
    }
    usage = host
    host.dataset.flUsage = ""
    host.popover = "auto"
    host.addEventListener("toggle", usageToggled, { signal })
    host.showPopover()
    find("button:not([disabled])", host)?.focus({ preventScroll: true })
  }
  function openUsage() {
    dismissUsage()
    const summary = tracker()
    const strip = summary?.closest<HTMLElement>(".usage-tracker-sidebar")
    if (summary && strip) {
      if (summary.ariaExpanded !== "true") summary.click()
      showUsage(strip)
      return
    }
    const page = usagePage()
    if (page) return page.click()
    const control = stock()
    if (!control) return
    if (control.ariaExpanded !== "true") control.click()
    // The stock plugin mounts its disclosure separately from its button.
    let attempts = 0
    function reveal() {
      stockFrame = 0
      const section = sidebarControl('section[aria-label="Provider usage"]')
      if (section) showUsage(section)
      else if (++attempts < 30) stockFrame = requestAnimationFrame(reveal)
    }
    stockFrame = requestAnimationFrame(reveal)
  }
  const settings = () => sidebarControl('button[aria-label^="Settings"]')
  const expandButton = button("Expand sidebar", expand, "expand")
  const tools = document.createElement("div")
  tools.className = "fl-tools"
  tools.popover = "auto"
  const more = button("More actions", () => {}, "more")
  more.popoverTargetElement = tools
  const usageButton = button("Usage", openUsage)
  const pageButton = button("Usage history", () => usagePage()?.click())
  const settingsButton = button("Settings", () => settings()?.click())
  tools.append(usageButton, pageButton, settingsButton)
  tools.addEventListener("click", e => {
    if (e.target instanceof HTMLButtonElement) tools.hidePopover()
  }, { capture: true })
  tools.addEventListener("beforetoggle", e => {
    if (e.newState === "open") {
      hide()
      usageButton.hidden = !(tracker() || usagePage() || stock())
      pageButton.hidden = !(tracker() && usagePage())
      settingsButton.hidden = !settings()
      for (const item of [usageButton, pageButton, settingsButton]) item.removeAttribute("autofocus")
      ;[usageButton, pageButton, settingsButton].find((item) => !item.hidden)?.setAttribute("autofocus", "")
    }
  })
  root.append(tools)
  dock.append(bots, button("Search bots and threads", search, "search"), more, expandButton)
  let refreshRows = () => {}
  let pressed: number | null = null
  function setPin(value: boolean) {
    // Pinning lets a waiting bot onto the rail.
    if (value !== pinned) schedule()
    pinned = value
    drawer.toggleAttribute("data-pinned", pinned)
    const pin = find("[data-fl-pin]", drawer)
    if (pin) {
      pin.ariaPressed = String(value)
      pin.title = value ? "Unpin panel" : "Pin panel"
    }
  }
  function show(row: HTMLElement, lock: boolean) {
    clearTimeout(timer)
    if (row === agent) {
      if (lock && pinned) return hide()
      setPin(lock)
      refreshRows()
      return
    }
    hide()
    agent = row
    const shownName = row.dataset.botLabel || row.dataset.agent || ""
    drawer.ariaLabel = shownName + " threads"
    renderBots(agents(shell!))
    const picker = find("[data-thread-picker]", row)
    if (picker?.ariaExpanded === "false") {
      openedPicker = picker
      picker.click()
    }

    const bar = block("fl-bar")
    const title = document.createElement("strong")
    title.textContent = shownName
    const pin = button("Pin panel", () => setPin(!pinned), "pin")
    pin.dataset.flPin = ""
    bar.append(title, pin, button("Close", hide, "close"))
    const list = block("fl-rows")
    list.ariaLabel = drawer.ariaLabel
    const active = block("fl-active")
    const earlier = block("fl-earlier")
    const heading = block("fl-label", "Earlier")
    const searchBox = block("fl-find")
    searchBox.innerHTML = icon("search")
    const input = document.createElement("input")
    input.type = "search"
    input.placeholder = input.ariaLabel = "Search earlier chats"
    searchBox.append(input)
    const scope = block("fl-label", "Search covers loaded earlier chats. Show more threads to search further.")
    const messages = block("fl-messages")
    messages.ariaLive = "polite"
    const choices = new Map<string, boolean>()
    const searchChoices = new Map<string, boolean>()
    let all = false
    const more = button("Show all", () => {
      all = !all
      input.value = ""
      refreshRows()
      if (all) input.focus()
      else more.scrollIntoView?.({ block: "nearest" })
    })
    more.className = "fl-more"
    input.oninput = () => {
      searchChoices.clear()
      refreshRows()
    }
    const next = button("Show more threads", () => forward("more"))
    next.className = "fl-more"
    list.append(active, heading, searchBox, scope, earlier, next, more, messages)
    const create = button("New chat with " + shownName, () => forward("new"), "plus")
    create.append("New chat")
    create.className = "fl-new"
    drawer.replaceChildren(bar, list, create)
    setPin(lock)
    drawer.hidden = false

    function sourceList() {
      const id = find("[data-thread-picker]", row)?.getAttribute("aria-controls")
      const source = id && document.getElementById(id)
      return source && row.contains(source) ? source : null
    }
    const loadSelector = "button:not([data-roster-subthread])"
    function forward(kind: "new" | "more" | "thread", id?: string) {
      if (row !== agent) return
      const source = sourceList()
      let target
      if (kind === "new") target = find("[data-new-chat]", row)
      else if (source && kind === "more") target = find(loadSelector, source)
      else if (source) {
        target = Array.from(source.querySelectorAll<HTMLElement>("[data-roster-subthread]"))
          .find(el => el.dataset.rosterSubthread === id)
      }
      if (!target || isDisabled(target)) return refreshRows()
      target.click()
      if (kind === "more") requestAnimationFrame(() => refreshRows())
      else hide()
    }

    type Entry = Chat & { note?: string; working: boolean; disabled: boolean; current: string | null }
    function readChat(el: HTMLElement): Entry {
      const depth = Math.max(0, Math.trunc(Number(el.dataset.threadDepth) || 0))
      const tone = find("[data-subthread-dot]", el)?.dataset.subthreadDot
      const original = find(":scope > span:not([aria-hidden],[data-subthread-dot])", el)?.textContent
      const label = el.title || el.ariaLabel || el.textContent || "Open"
      const details = chatDetails(label, depth, tone, original ?? undefined)
      // A chat can need you while its helpers work, so read the ring itself too.
      const working = isWorking(details.status) || !!find("[data-working-ring]", el)
      return { id: el.dataset.rosterSubthread!, depth, disabled: isDisabled(el), current: el.ariaCurrent, working, ...details }
    }

    function renderGroup(group: ReturnType<typeof groupChats<Entry>>[number], hasWaiting: boolean, query: string) {
      const { lead, helpers, waiting, strongest } = group
      const helperMatch = query && helpers.some(c => c.title.toLowerCase().includes(query))
      const open = helperMatch ? searchChoices.get(lead.id) ?? true : isExpanded(group, choices, hasWaiting)
      const card = block(strongest ? "fl-card" : "fl-old")
      const parents = [card]
      for (const chat of open ? [lead, ...helpers] : [lead]) {
        const root = chat === lead
        const head = block("fl-head")
        const answer = chat.status === "Needs you" ? chat : root && !open ? waiting : undefined
        const foldedResult = root && !open && strongest === "Unread" && chat.status !== "Unread"
        const status = answer ? "Needs you" : foldedResult ? "Unread" : chat.status
        const item = button(chat.title, () => forward("thread", chat.id))
        item.className = "fl-chat"
        item.dataset.flThread = chat.id
        item.ariaCurrent = chat.current
        item.disabled = chat.disabled
        item.removeAttribute("aria-label")
        const copy = document.createElement("span")
        copy.textContent = chat.title
        const note = (text: string, need = false) => {
          const small = document.createElement("small")
          small.textContent = text
          if (need) small.className = "fl-wait"
          copy.append(small)
        }
        const summary = root && helpers.length ? helperSummary(group) : ""
        if (answer) note(answer === chat ? "Waiting for your answer" : "Helper waiting for your answer", true)
        if (chat.status === "Needs you" && chat.working && !summary.endsWith(" working")) note("Helpers working")
        if (chat.status === "Unread") note("Finished, not opened yet")
        else if (chat.note === "Helpers working" && summary.endsWith(" working")) { /* The count below says it. */ }
        else if (chat.status && !["Working", "Needs you"].includes(chat.status)) note(chat.note ?? chat.status)
        if (foldedResult) note("Helper finished, not opened yet")
        if (summary) note(summary)
        if (strongest || helpers.length) {
          const dot = document.createElement("i")
          dot.className = "fl-dot"
          dot.dataset.status = status
          if (chat.working) turnRing(dot, !!answer)
          dot.setAttribute("role", "img")
          dot.ariaLabel = (status || "Not running") + (answer && chat.working ? ", work in progress" : "")
          item.replaceChildren(dot, copy)
        } else item.replaceChildren(copy)
        head.append(item)
        if (answer) {
          const go = button("Answer", () => forward("thread", answer.id))
          go.ariaLabel = go.title = "Answer in " + answer.title
          go.className = "fl-answer"
          go.dataset.answer = answer.id
          go.disabled = answer.disabled
          head.append(go)
        }
        if (root && helpers.length) {
          const toggle = button("Helpers for " + lead.title, () => {
            const folds = helperMatch ? searchChoices : choices
            folds.set(lead.id, !open)
            refreshRows()
          }, "down")
          toggle.dataset.fold = lead.id
          toggle.ariaExpanded = String(open)
          head.append(toggle)
        }
        // Each branch extends through its nested rows until its last child.
        // Cap indentation to keep room for wrapped titles on a phone.
        const depth = root ? 0 : Math.min(chat.depth, parents.length, 3)
        if (depth) {
          parents.length = depth
          const child = block("fl-child")
          parents[depth - 1].append(child)
          parents.push(child)
        }
        parents[depth].append(head)
      }
      return card
    }

    let previous = ""
    refreshRows = () => {
      // Reordering a button between pointerdown and click loses that click.
      // Re-read the source on release and resolve the action by live id.
      if (pressed !== null) return
      const source = sourceList()
      const chats = Array.from(source?.querySelectorAll<HTMLElement>("[data-roster-subthread]") ?? [], readChat)
      const notices = Array.from(source?.querySelectorAll("p") ?? [], p => p.textContent || "")
      const load = source && find(loadSelector, source)
      const start = find("[data-new-chat]", row)
      create.hidden = !start
      create.disabled = !start || isDisabled(start)
      next.disabled = !load || isDisabled(load)
      const query = input.value.trim().toLowerCase()
      const signature = JSON.stringify([chats, notices, !!load, all, query, [...choices], [...searchChoices]])
      if (signature === previous) return
      previous = signature
      const focused = document.activeElement as HTMLElement | null
      const selected = focused && list.contains(focused) ? focused : null
      const key = selected?.dataset
      const groups = groupChats(chats)
      const cards = groups.filter(g => g.strongest)
      const old = groups.filter(g => !g.strongest)
      const waiting = cards.some(g => g.waiting)
      const limit = cards.length ? 3 : 7
      const visible = old.filter((g, i) => {
        const members = [g.lead, ...g.helpers]
        if (all) return members.some(c => c.title.toLowerCase().includes(query))
        return i < limit || members.some(c => c.current === "page" || c.id === key?.flThread || c.id === key?.fold)
      })
      for (const group of groups) {
        if (!choices.has(group.lead.id) && group.helpers.some(c => c.current === "page" || c.id === key?.flThread))
          choices.set(group.lead.id, true)
      }
      active.replaceChildren(...cards.map(g => renderGroup(g, waiting, "")))
      if (!cards.length && chats.length) active.append(block("fl-label", "Nothing running"))
      heading.hidden = !old.length && !load && !all
      searchBox.hidden = !all
      scope.hidden = next.hidden = !all || !load
      earlier.replaceChildren(...visible.map(g => renderGroup(g, waiting, query)))
      if (all && !visible.length) earlier.append(block("fl-label", "No matching chats"))
      more.hidden = !all && !load && old.length <= visible.length
      more.textContent = more.title = more.ariaLabel = all ? "Show less" : "Show all"
      more.ariaExpanded = String(all)
      if (!chats.length && !notices.length && !load) notices.push("Loading threads…")
      messages.replaceChildren(...notices.map(text => {
        const p = document.createElement("p")
        p.textContent = text
        return p
      }))
      if (selected && (!selected.isConnected || selected.hidden)) {
        const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>("button:not(:disabled,[hidden])"))
        const match = buttons.find(b => (key?.flThread && b.dataset.flThread === key.flThread) ||
          (key?.fold && b.dataset.fold === key.fold) || (key?.answer && b.dataset.answer === key.answer))
        const fallback = key?.answer ? buttons.find(b => b.dataset.flThread === key.answer) : null
        ;(match ?? fallback ?? buttons[0] ?? pin).focus({ preventScroll: true })
      }
    }
    refreshRows()
  }
  function leave() {
    clearTimeout(timer)
    if (pinned || !agent) return
    timer = window.setTimeout(() => {
      if (!pinned && !drawerHasKeyboardFocus()) hide()
    }, 170)
  }
  drawer.addEventListener("focusout", (e) => {
    if (e.relatedTarget instanceof window.Node && drawer.contains(e.relatedTarget)) return
    if (!mobile.matches && !drawer.matches(":hover") && !bots.matches(":hover")) leave()
  }, { signal })
  drawer.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") keyboardDrawer = false
    if (e.target instanceof Element && e.target.closest("button")) pressed = e.pointerId
  }, { signal })
  const release = (e: PointerEvent) => {
    if (pressed === e.pointerId) {
      pressed = null
      schedule()
    }
  }
  // The focused bot held its spot. A waiting one can have it now.
  bots.addEventListener("focusout", schedule, { signal })
  window.addEventListener("pointerup", release, { signal, capture: true })
  window.addEventListener("pointercancel", release, { signal, capture: true })
  window.addEventListener("blur", () => {
    if (pressed !== null) { pressed = null; schedule() }
  }, { signal })
  drawer.addEventListener("keydown", (e) => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.target instanceof Element && e.target.matches("input")) {
      if (e.key === "ArrowDown") {
        const first = find(".fl-earlier [data-fl-thread]:enabled", drawer)
        if (first) {
          e.preventDefault()
          first.focus()
        }
      }
      return
    }
    if (!mobile.matches && e.key === "ArrowLeft") {
      e.preventDefault()
      hide()
      return
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    const rows = Array.from(drawer.querySelectorAll<HTMLButtonElement>(".fl-rows button:not([disabled],[hidden]), .fl-new:not([disabled],[hidden])"))
    if (!rows.length) return
    const index = rows.indexOf(document.activeElement as HTMLButtonElement)
    if (index === -1) {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        rows[0].focus({ preventScroll: true })
      }
      return
    }
    const next = e.key === "ArrowDown" ? index + 1 : index - 1
    if (next >= 0 && next < rows.length) {
      e.preventDefault()
      rows[next].focus()
    }
  }, { signal })
  drawer.onpointerenter = () => clearTimeout(timer)
  drawer.onpointerleave = (e) => {
    if (e.pointerType === "mouse") leave()
  }
  // BB animates its original SVG in place. Mirror only the changing parts,
  // keeping the dock button and its locally scoped gradient IDs intact.
  let avatarId = 0
  const sources = new WeakMap<Element, Element>()
  const mirrors = new WeakMap<Element, Element>()
  // Forward hover only. Team owns wake and the return to idle. Never
  // forward activation to the underlying sidebar link.
  let hoveredFace: Element | null = null
  let releaseFrame = 0
  function hoverFace(face: Element | null) {
    cancelAnimationFrame(releaseFrame)
    if (face === hoveredFace) return
    hoveredFace?.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse" }))
    hoveredFace = face
    face?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }))
  }
  function renderBots(roster: HTMLElement[]) {
    const activeBot = roster.find(row => primaryAction(row)?.ariaCurrent === "page")?.dataset.agent
    if (activeBot && activeBot !== "Chief" && activeBot !== recent[0]) {
      recent = [activeBot, ...recent.filter(name => name !== activeBot)].slice(0, dockLimit)
      try {
        window.localStorage.setItem(recentKey, JSON.stringify(recent))
      } catch {
        // The in-memory list still works.
      }
    }
    // Chief and the bot in use keep their places. Questions, then new results,
    // come ahead of recent bots. Sidebar order keeps buttons still when switching.
    const available = new Set(roster.map(row => row.dataset.agent!))
    const shown = Array.from(bots.querySelectorAll<HTMLElement>("[data-bot]"), el => el.dataset.bot!)
    const focusedBot = bots.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.bot : undefined
    // Nobody new moves in beside an open history.
    const held = agent && !pinned ? shown : []
    // Bots already on the rail go first, so a full rail doesn't reshuffle.
    const order = [...shown, ...recent, ...available]
    const having = (mark: string) => {
      const marked = new Set(roster.filter(row => find(mark, row)).map(row => row.dataset.agent!))
      return order.filter(name => marked.has(name))
    }
    const selected = new Set<string>()
    for (const name of ["Chief", activeBot, agent?.dataset.agent, focusedBot, ...held,
      ...having('[data-trailing-dot="needsYou"]'), ...having("a[data-opens-result]"), ...recent, ...available]) {
      if (name && available.has(name)) selected.add(name)
      if (selected.size === dockLimit) break
    }
    const rows = roster.filter(row => selected.has(row.dataset.agent!))
    if (agent && !rows.includes(agent)) hide()
    const existing = new Map(
      Array.from(bots.querySelectorAll<HTMLButtonElement>("button[data-bot]"), (el) => [el.dataset.bot!, el]),
    )
    const ordered = rows.map((row) => {
      const name = row.dataset.agent!
      let el = existing.get(name)
      if (!el) {
        let pointerType = ""
        el = button(name, (event) => {
          const touch =
            mobile.matches ||
            (typeof PointerEvent !== "undefined" && event instanceof PointerEvent && event.pointerType
              ? event.pointerType === "touch"
              : pointerType === "touch")
          pointerType = ""
          tile.onpointermove = null
          clearTimeout(timer)
          const live = agents(shell!).find((r) => r.dataset.agent === name)
          if (!live) return expand()
          // A tap can enter and leave in one React batch. Let Team see
          // the interaction before releasing it on the next frame.
          if (mobile.matches) {
            const avatar = find("[data-avatar-mood]", live)
            if (avatar?.querySelector("svg")) {
              hoverFace(avatar)
              releaseFrame = requestAnimationFrame(() => hoverFace(null))
            }
          }
          const hasPicker = !!find("[data-thread-picker]", live)
          // Forward explicit destinations. Ordinary chats keep their history picker.
          if (touch && hasPicker && !find("a[data-opens-result],a[data-open-direct]", live)) {
            if (agent === live) return hide()
            show(live, pinned)
            if (!drawer.hidden && document.activeElement === el) focusDrawer()
            return
          }
          const target = primaryAction(live)
          if (!target || isDisabled(target)) return
          hide()
          target.click()
        })
        el.dataset.bot = name
        const tile = el
        tile.onpointerdown = (e) => {
          pointerType = e.pointerType
        }
        tile.onpointercancel = () => {
          pointerType = ""
        }
        tile.onkeydown = (e) => {
          if (e.isComposing || e.ctrlKey || e.metaKey || e.shiftKey) return
          if (e.key === "Enter" || e.key === " ") {
            pointerType = ""
            return
          }
          const openHistory =
            (!mobile.matches && !e.altKey && e.key === "ArrowRight") ||
            (e.altKey && e.key === "ArrowDown")
          if (!openHistory) return
          const live = agents(shell!).find((r) => r.dataset.agent === name)
          if (!live || !find("[data-thread-picker]", live)) return
          e.preventDefault()
          tile.onpointermove = null
          clearTimeout(timer)
          if (agent !== live || drawer.hidden) show(live, false)
          keyboardDrawer = true
          focusDrawer()
        }
        tile.onpointerenter = (e) => {
          const face = sources.get(tile)
          if (e.pointerType === "mouse" && face?.matches("svg")) hoverFace(face.parentElement)
          // A rail folding back under a stationary cursor isn't a hover.
          if (e.pointerType === "mouse" && !mobile.matches) tile.onpointermove = preview
        }
        function preview() {
          tile.onpointermove = null
          clearTimeout(timer)
          if (pinned || drawerHasKeyboardFocus()) return
          timer = window.setTimeout(() => {
            const live = agents(shell!).find((r) => r.dataset.agent === name)
            if (tile.isConnected && live && find("[data-thread-picker]", live)) show(live, false)
            else if (agent && !pinned) hide()
          }, 140)
        }
        tile.onpointerleave = (e) => {
          tile.onpointermove = null
          if (hoveredFace === sources.get(tile)?.parentElement) hoverFace(null)
          if (e.pointerType === "mouse") leave()
        }
      }
      existing.delete(name)
      const link = primaryAction(row)
      const avatar = find("[data-avatar-mood]", row)
      const face = avatar?.querySelector("img,svg")
      const dot =
        find("[data-trailing-dot]", row) ||
        (name === "Chief"
          ? row.querySelector<HTMLElement>('a > span > span[aria-hidden="true"]:not([data-avatar-mood])')
          : null)
      const working = !!find('[data-dot="running"]', row)
      const hasResult = !!find("a[data-opens-result]", row)
      const hasPicker = !!find("[data-thread-picker]", row)
      const label = link?.getAttribute("aria-label") || name
      el.ariaLabel = el.title = label
      if (hasPicker) {
        el.setAttribute("aria-controls", drawer.id)
        el.ariaExpanded = String(agent === row)
        if (mobile.matches) {
          el.removeAttribute("aria-keyshortcuts")
          el.removeAttribute("aria-describedby")
        } else {
          el.setAttribute("aria-keyshortcuts", "ArrowRight")
          el.setAttribute("aria-describedby", (hasResult ? resultHint : botHint).id)
        }
      } else {
        el.removeAttribute("aria-controls")
        el.removeAttribute("aria-expanded")
        el.removeAttribute("aria-keyshortcuts")
        el.removeAttribute("aria-describedby")
      }
      el.ariaCurrent = link?.ariaCurrent || null
      const expression = avatar?.dataset.avatarExpression
      const autoWork = !!avatar?.hasAttribute("data-avatar-auto-work")
      const asking = avatar?.dataset.avatarMood === "waiting"
      const shine = face?.querySelector("[data-avatar-catchlights]")?.getAttribute("opacity")
      const visual = JSON.stringify([
        expression,
        autoWork,
        shine,
        face?.getAttribute("src"),
        avatar?.dataset.avatarMood,
        avatar?.dataset.avatarShape,
        face?.querySelector("radialGradient")?.innerHTML,
        avatar?.dataset.avatarMotion,
        mobile.matches,
        avatar?.dataset.avatarEyeColor,
        dot?.style.backgroundColor,
        dot?.dataset.trailingDot,
        working,
        hasResult,
      ])
      if (el.dataset.visual !== visual || (face && sources.get(el) !== face)) {
        el.dataset.visual = visual
        const copy = face?.cloneNode(true) as Element | undefined
        if (copy && face) {
          sources.set(el, face)
          const originals = [face, ...Array.from(face.querySelectorAll("*"))]
          const ids = new Map<string, string>()
          const elements = [copy, ...Array.from(copy.querySelectorAll("*"))]
          // SVG fragment URLs decode %20, but DOM ids do not. Keep the
          // source's unique ids and give each clone a URL-safe namespace.
          const prefix = "fl-" + ++avatarId + "-"
          for (const n of elements) if (n.id) ids.set(n.id, prefix + n.id)
          elements.forEach((n, index) => {
            if (n.matches("g,[data-avatar-eye]")) mirrors.set(originals[index], n)
            if (n.id && ids.has(n.id)) n.id = ids.get(n.id)!
            for (const attr of Array.from(n.attributes)) {
              let value = attr.value
              ids.forEach((replacement, id) => {
                value = value.split(`url(#${id})`).join(`url(#${replacement})`)
                if (value === `#${id}`) value = `#${replacement}`
              })
              if (attr.name === "aria-labelledby" || attr.name === "aria-describedby") {
                value = value
                  .split(/\s+/)
                  .map((id) => ids.get(id) ?? id)
                  .join(" ")
              }
              if (value !== attr.value) n.setAttribute(attr.name, value)
            }
          })
          if (mobile.matches && avatar?.dataset.avatarMotion === "full") {
            const lid = phoneLids.get(expression === "focused" ? "neutral" : expression ?? "")
            const gaze = copy.querySelector<SVGGElement>("[data-avatar-gaze]")
            if (gaze && autoWork) {
              gaze.dataset.flWorkGaze = ""
              gaze.style.animationDelay = -(rows.indexOf(row) * 1.7) + "s"
            }
            for (const eye of Array.from(copy.querySelectorAll("[data-avatar-eye]"))) {
              const resting = expression === "focused" ? lid : eye.getAttribute("data-avatar-eye-rest") ?? lid
              if (resting) eye.setAttribute("d", resting)
              const group = eye.parentElement
              if (!group) continue
              // A drawer closed mid-blink can retain the director's overrides.
              group.style.removeProperty("--bb-lid-fill")
              group.style.removeProperty("--bb-glint-opacity")
              if (expression === "nap" || (expression === "sleepy" && shine === "0")) {
                group.style.transform = "none"
                continue
              }
              if (expression === "happy" || expression === "sparkle") {
                group.style.transform = "none"
                continue
              }
              group.dataset.flBlink = ""
              group.style.animationDelay = -(rows.indexOf(row) * 0.7) + "s"
            }
          }
          el.replaceChildren(copy)
        } else el.textContent = name.slice(0, 2)
        if (working) {
          const ring = document.createElement("span")
          ring.ariaHidden = "true"
          ring.className = "fl-face-ring"
          ring.append(turnRing(document.createElement("i"), asking || dot?.dataset.trailingDot === "needsYou", hasResult))
          el.append(ring)
        }
        else if (asking || dot?.style.backgroundColor) {
          const indicator = document.createElement("span")
          indicator.ariaHidden = "true"
          indicator.dataset.faceDot = asking ? "needsYou" : dot?.dataset.trailingDot ?? ""
          // The working ring's footprint, so a finished bot stays as easy to spot as a busy one.
          Object.assign(indicator.style, {
            position: "absolute",
            right: "1px",
            bottom: "2px",
            boxSizing: "border-box",
            width: "14px",
            height: "14px",
            borderRadius: "50%",
            border: "2px solid var(--sidebar,var(--background))",
            backgroundColor: asking ? "var(--amber,#e08a00)" : dot?.style.backgroundColor,
          })
          el.append(indicator)
        }
      }
      return el
    })
    existing.forEach((el) => el.remove())
    ordered.forEach((el, index) => {
      if (bots.children[index] !== el) bots.insertBefore(el, bots.children[index] || null)
    })
    const active = ordered.find((el) => el.ariaCurrent === "page")
    const activeName = active?.dataset.bot || ""
    if (bots.dataset.active !== activeName) {
      bots.dataset.active = activeName
      if (active)
        requestAnimationFrame(() => {
          if (!active.isConnected || bots.hidden || dock.hidden) return
          const outer = bots.getBoundingClientRect(),
            inner = active.getBoundingClientRect()
          const left =
            inner.left < outer.left
              ? inner.left - outer.left
              : inner.right > outer.right
                ? inner.right - outer.right
                : 0
          const top =
            inner.top < outer.top
              ? inner.top - outer.top
              : inner.bottom > outer.bottom
                ? inner.bottom - outer.bottom
                : 0
          if (left || top) bots.scrollBy({ left, top, behavior: "auto" })
        })
    }
  }
  function sync(start?: number) {
    navigated()
    const next = find("[data-app-shell]")
    if (shell !== next) {
      resetFold()
      shell = next
    }
    const side = panel()
    watchSidebar(side)
    const content = side && find('[data-sidebar="content"]', side)
    const available = !!(content && find("[data-classic-sidebar]", content) && shell)
    if (stockFrame && (!available || !focused || expanded)) dismissUsage()
    if (usage && (!available || !focused || expanded || !usage.isConnected || side?.dataset.state === "open" ||
        (usage.matches(".usage-tracker-sidebar") && !find(".usage-tracker-sidebar__details", usage)))) dismissUsage()
    if ((!available || !focused || expanded || (mobile.matches && side?.dataset.state === "open"))
      && tools.matches(":popover-open")) tools.hidePopover()
    if (!available || !focused || expanded || !hoveredFace?.isConnected) hoverFace(null)
    if (!available) {
      expanded = false
      resetFold()
      removeControls()
      dock.hidden = true
      hide()
      return
    }
    // Change chat height only once BB slides it back onscreen. A resize
    // outside the viewport makes Hotz discard its fixed helper button.
    if (mobile.matches && side!.dataset.state === "open" && focused !== !!shell!.dataset.flMode) return
    if (!focused) {
      resetFold()
      removeControls()
      dock.hidden = true
      return
    }
    watchSlide(mobile.matches ? find('[data-sidebar="inset"]', shell!) : null)
    if (mobile.matches) {
      const open = side!.dataset.state === "open"
      // During BB's 220 ms settle it ignores further toggles. Keep just
      // the latest intent and reconcile it once the native state commits.
      const back = shell!.dataset.flReturn
      if (back && back !== side!.dataset.state && !inset?.style.translate) {
        trigger()?.click()
        shell!.removeAttribute("data-fl-return")
      }
      if (expanded && !open) clearSearch()
      expanded = open
    }
    const roster = agents(side!)

    const mode = expanded ? "expanded" : "dock"
    const previous = shell!.dataset.flMode
    const level = find("[data-avatar-motion]", side!)?.dataset.avatarMotion
    const motion = level === "full" && !reduced.matches
    shell!.dataset.flMotion = root.dataset.flMotion = motion ? "full" : "off"
    shell!.dataset.flMode = mode
    if (mobile.matches || !motion || !previous) {
      fold.finish()
      dock.hidden = expanded
    } else if (previous !== mode) {
      fold.move(side!, expanded, start)
    }
    if (expanded) placeCollapse(content, previous !== mode)
    else if (mobile.matches) {
      if (returningToDock) expandButton.focus({ preventScroll: true })
      removeControls()
    }
    if ((expanded || (agent && !roster.includes(agent))) && (agent || timer)) hide()
    if (!expanded) {
      renderBots(roster)
      refreshRows()
    }
  }
  function schedule() {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        sync()
      })
  }
  // Only structural changes outside the sidebar can replace a layout anchor.
  const markers = '[data-app-shell],[data-sidebar="panel"],[data-thread-window],[data-role-chat-identity]'
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (root.contains(record.target) || watched?.contains(record.target)) continue
      if (
        [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
          (n) => n instanceof Element && (n.matches(markers) || n.querySelector(markers)),
        )
      ) {
        schedule()
        return
      }
    }
  })
  observer.observe(document.body, { subtree: true, childList: true })
  let watched: HTMLElement | null = null
  let detailed = false
  const sidebarObserver = new MutationObserver((records) => {
    for (const record of records) {
      const key =
        record.attributeName
      const source = record.target
      // BB toggles the desktop wrapper directly for shortcuts. The Focus
      // rail can hide an unfolded list, so a native fold from the rail
      // means open the list (expand also restores BB's hidden content).
      if (key === "data-state" && source instanceof HTMLElement && source === watched?.parentElement) {
        if (record.oldValue === source.dataset.state) continue
        if (!mobile.matches && focused && isAvailable()) {
          if (!expanded) expand()
          else if (source.dataset.state === "collapsed") collapseSidebar()
        }
        continue
      }
      // Probing a CSS-hidden slot inserts and removes the button in one sync.
      // Don't schedule another probe in response to those two mutations.
      if (probingHiddenSlot && record.type === "childList" &&
          (record.addedNodes[0] === collapse || record.removedNodes[0] === collapse)) continue
      if ((key === "class" || key === "style") && source instanceof Element &&
          expanded && source.matches("[data-sidebar-collapse-slot],:has([data-sidebar-collapse-slot])")) schedule()
      if (key === "class") continue
      if (key === "opacity" && !(source instanceof Element && source.matches("[data-avatar-catchlights]"))) continue
      if ((key === "style" || key === "d") && source instanceof Element) {
        if (!dock.hidden && !mobile.matches) {
          const copy = mirrors.get(source)
          if (copy?.isConnected) {
            const value = source.getAttribute(key)
            if (value === null) copy.removeAttribute(key)
            else if (copy.getAttribute(key) !== value) copy.setAttribute(key, value)
          }
        }
        if (!source.matches("[data-subthread-dot],[data-trailing-dot]")) continue
      }
      schedule()
    }
  })
  function watchSidebar(side: HTMLElement | null) {
    if (watched === side && detailed === focused) return
    sidebarObserver.disconnect()
    if (watched !== side) fold.finish()
    watched = side
    detailed = focused
    if (focused && side?.parentElement)
      sidebarObserver.observe(side.parentElement, { attributeFilter: ["data-state"], attributeOldValue: true })
    if (side)
      sidebarObserver.observe(side, {
        subtree: true,
        childList: true,
        characterData: focused,
        attributeFilter: focused
          ? [
              "data-sidebar-collapse-slot",
              "class",
              "hidden",
              "inert",
              "aria-hidden",
              "aria-current",
              "data-avatar-expression",
              "data-avatar-auto-work",
              "opacity",
              "data-avatar-mood",
              "data-avatar-motion",
              "d",
              "data-state",
              "src",
              "stop-color",
              "data-classic-sidebar",
              "aria-label",
              "data-subthread-dot",
              "data-thread-depth",
              "data-roster-subthread",
              "aria-controls",
              "data-trailing-dot",
              "data-opens-result",
              "disabled",
              "aria-disabled",
              "aria-expanded",
              "title",
              "style",
            ]
          : ["data-classic-sidebar", "data-state"],
      })
  }
  reduced.addEventListener("change", () => sync(), { signal })
  window.addEventListener("resize", () => {
    fold.finish()
    if (expanded) schedule()
  }, { signal })
  let route = location.pathname
  function navigated() {
    if (route === location.pathname) return
    route = location.pathname
    if (!focused) return
    hide()
    dismissUsage()
    if (tools.matches(":popover-open")) tools.hidePopover()
    sidebarControl("[data-simple-tools]")?.dispatchEvent(new Event("focus-layout:dismiss"))
    if (expanded) {
      clearSearch()
      expanded = false
      // BB closes its own phone drawer when a destination is selected.
      if (mobile.matches && panel()?.dataset.state === "open" && !inset?.style.translate) trigger()?.click()
    }
    schedule()
  }
  const navigation = "navigation" in window && window.navigation instanceof EventTarget ? window.navigation : null
  navigation?.addEventListener("currententrychange", navigated, { signal })
  window.addEventListener("popstate", () => {
    if (focused) hide()
    navigated()
  }, { signal })
  mobile.addEventListener(
    "change",
    () => {
      fold.finish()
      expanded = false
      hide()
      schedule()
    },
    { signal },
  )
  document.addEventListener(
    "keydown",
    (e) => {
      // BB focuses the composer after navigation and consumes Escape.
      // Leave menus and IME alone, but still dismiss a history preview.
      if (find("dialog[open]") || tools.matches(":popover-open") || usage) return
      const available = isAvailable()
      const escape = focused && available && e.key === "Escape"
      if (escape) clearTimeout(timer)
      const dismissPreview = escape && agent && e.target instanceof Element &&
        e.target.closest("[data-app-composer]") &&
        !find('[role=menu],[role=listbox],[aria-expanded=true][aria-haspopup]')
      if (
        (e.defaultPrevented && !dismissPreview) ||
        e.isComposing ||
        e.repeat ||
        e.altKey ||
        find("[role=dialog][data-state=open]:not([data-sidebar])")
      )
        return
      const editing = (e.target as Element)?.closest?.(
        "input,textarea,[contenteditable]:not([contenteditable=false]),[role=textbox]",
      )
      if ((e.metaKey || e.ctrlKey) && (editing || !available)) return
      if (focused && available && !editing && !e.shiftKey &&
          ((e.metaKey || e.ctrlKey) ? e.key.toLowerCase() === "k" : e.key === "/")) {
        e.preventDefault()
        search()
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault()
        toggle(!focused)
      } else if (escape) {
        if (agent) hide()
        else if (expanded && !mobile.matches) collapseSidebar()
      }
    },
    { signal },
  )
  document.addEventListener(
    "click",
    (e) => {
      if (!focused || !isAvailable() || !e.isTrusted) return
      if (e.target instanceof Element && e.target.closest("[data-layout-choice]")) {
        expanded = false
        hide()
        resetFold()
        removeControls()
        dock.hidden = true
        return
      }
      if (e.target instanceof Element && e.target.closest('[data-sidebar="trigger"]')) {
        if (mobile.matches) {
          const state = panel()?.dataset.state
          if (!shell?.dataset.flMode || !state || !inset?.style.transition.startsWith("translate")) return
          e.preventDefault()
          e.stopPropagation()
          if (shell.dataset.flReturn) delete shell.dataset.flReturn
          else shell.dataset.flReturn = state
          return
        }
        e.preventDefault()
        e.stopPropagation()
        if (expanded) collapseSidebar()
        else expand()
      }
    },
    { capture: true, signal },
  )
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (agent && !pinned && !root.contains(e.target as Node)) hide()
    },
    { signal },
  )
  root.setAttribute(focusPreferenceAttribute, String(focused))
  root.addEventListener(focusPreferenceEvent, event => {
    const enabled = (event as CustomEvent<unknown>).detail
    if (typeof enabled === "boolean" && enabled !== focused) toggle(enabled, false)
  }, { signal })
  window.addEventListener("storage", event => {
    if (event.key === focusPreferenceStorage && savedFocus() !== focused) toggle(savedFocus(), false)
  }, { signal })
  sync()
  return () => {
    hoverFace(null)
    dismissUsage()
    sidebarControl("[data-simple-tools]")?.dispatchEvent(new Event("focus-layout:dismiss"))
    observer.disconnect()
    sidebarObserver.disconnect()
    hide()
    resetFold()
    removeControls()
    root.remove()
    css.remove()
    // Last: closing a history or losing focus asks for a redraw.
    cancelAnimationFrame(frame)
  }
}
