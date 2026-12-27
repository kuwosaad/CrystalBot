---
name: crystalbot
description: Make, change or experiment with anything the user sees in CrystalBot, from a colour to a new widget, page or whole new layout. Use for /crystalbot and requests such as "make me a widget", "change my layout", "try a different sidebar", "put that back" or "what have I made".
---

# CrystalBot, your way

The user describes what they want, even loosely. You make it real, let them try it in a copy of CrystalBot, then switch it on. They never need to know which kind of change it is.

**The safety rule:** build beside CrystalBot, never inside it. Each creation is its own small plugin. If a layout crashes, BB shows its plain list until you restore CrystalBot. Plugins have full trust even in preview. Inspect code first.

## 1. Pick the lightest way

| They want | Do this |
| --- | --- |
| A colour, name, avatar, wallpaper, text size, motion | Change the setting. Record the old value first. |
| Something new on screen: a widget, card, page, button, badge | Make a **creation** |
| A different sidebar or whole layout | Read [layout.md](layout.md) before building or installing a chat list. |
| Different colours or fonts everywhere | Make a creation that ships a BB theme |
| A change to how CrystalBot itself behaves | Use the `liquid-ui-customization` skill if you have it, as a normal code job. Otherwise explain the limit and offer the closest creation. |

If two would work, take the one higher up. Decide the design yourself and show it. Ask only when two readings would give very different results.

## 2. Make it

1. Creations live in `<bb data folder>/crystalbot-creations/bb-plugin-crystal-<name>`. Look there first, because the user may mean something they already made.
2. Run `bb plugin new crystal-<name>` inside the creations folder. Set the name, description and icon. Remove sample components, hooks, lib, skills and unused dependencies. Then initialize Git inside the new folder and commit each working version.
3. Use the `bb-plugin-authoring` skill for the right slot and its current API. Use BB's hooks for chats. Mount widgets via `experimental_appOverlay` and portal into `[data-crystalbot-widgets]`. Wrap portal content in an element with `data-bb-plugin-root="" data-bb-plugin={__BB_PLUGIN_ID__}` for styles. Watch for remounts, fall back to a floating card when absent and offer a button beside the Focus rail when folded.
   For public bots call `bb.sdk.plugins.callRpc({pluginId:"running-threads-plus",method:"listCrystalBots",input:null,outputSchema})` server-side. Validate an array with Zod. Strings name, displayName, status. Nullable strings color, avatar, avatarStill, shape, eyes, eyeColor, threadId. String array threadIds lists each public bot’s unarchived chats, including Chief’s. Boolean needsYou. Use still images for phones and reduced motion.
4. Read `liquid-ui-design` if available. The sidebar is already glass. Avoid a second pane. Use BB's colour tokens, light and dark, a 390 px phone, 44 px tap targets, reduced motion. Show real data or an honest empty state, never made-up numbers.

A creation may read the user's chats and bots. It must not send anything out, spend money or act on chats unless the user asked for that.

## 3. Let them try it

From the installed plugin’s skills/crystalbot folder run `bash playground.sh start /path/to/installed/plugin` with the built CrystalBot package and dependencies (see `bb plugin source running-threads-plus --json`). Requires local BB desktop on macOS, Node, Python 3 and jq. Set BB_DIST to the BB app dist folder if outside /Applications. Keep the shell alive. Apply the printed export, then `bash playground.sh add /path/to/creation` with dependencies installed. Repeat add after edits. For layouts use `bash isolated-bb.sh bb settings ui set sidebar.threadListProvider <plugin>/<provider>` (in source use ../liquid-ui-customization/scripts/isolated-bb.sh).

Check desktop and phone with `bash playground.sh shot dark preview.png` (also light, add --mobile). Requires Brave or BRAVE_BIN. In the copy, make it throw once and disable it once. Verify recovery both times, restore the code and confirm CrystalBot works. Share screenshots and a private preview if reachable. Run `bash playground.sh stop` when finished. The copy expires after two hours. If unavailable, report that and keep the real app unchanged.

## 4. Switch it on

With approval and required review, record previous settings. Before installing a layout, pin an automatic sidebar to CrystalBot as in [layout.md](layout.md). Run `bb plugin install <absolute-creation-path>`, select its provider or theme if applicable, open it and check that CrystalBot still works. Tell them it is on and that "put it back" undoes it.

## Put it back

- **Widget, page or theme:** restore previous settings and run `bb plugin disable crystal-<name>`
- **Layout:** select CrystalBot, disable the creation, then restore the recorded pick and check the screen
- **An earlier version:** check out that commit in the creation's folder and rebuild and reload it
- **BB won't load properly:** `bb plugin safe-mode on` stops every added plugin, including CrystalBot. Turn off the creation, then run `bb plugin safe-mode off`.

Disable rather than remove, so nothing they made is lost.
