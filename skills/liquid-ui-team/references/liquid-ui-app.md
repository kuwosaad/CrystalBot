# CrystalBot in the app

## Automatic approvals

Open Chief’s **Bot settings → Automatic approvals**. Choose **Careful** to limit automatic approvals or end a Hands-off hour early. In **Auto-approved log**, **Undo** and **Stop rule** change future approvals. They cannot reverse an action already taken.

## Answer a helper

Saved questions and system notices appear above the composer in CrystalBot. System notices stay in their chat after the turn ends. Choose **Dismiss** to close a notice without messaging the bot. If delivery is uncertain, check the chat before selecting **Mark handled**. This closes the card without resending.

An amber dot marks a bot waiting for input. Open its chat to answer a saved question with a choice, a note, or both. For a permission grant, select **Review permissions** and check the exact access before allowing it.

Ask cards appear above the composer in the Chief’s chat and the helper’s own chat when the helper is waiting. Pick a single choice to send it immediately. With free text, type your answer and press the arrow. Questions that accept several selections have a Send answers button.

Approve and Deny respond to the helper’s request. Some requests need the full permission controls in the helper’s chat. Once you answer in an Ask card, the session shows a compact confirmation.

## Create or find a bot

Use **+** beside Search. Enter a name and describe the bot’s role. Pick eyes, a colour, and a default provider and model if you want. Add a first task to start its first chat under the Chief. You can also create the bot now and give it work later. `bb team spawn <role> --prompt "…"` uses the bot’s provider and model defaults unless you override them.

Press `/` to focus Search. Type a bot or thread name to filter the roster. Enter at least three characters to look inside active chats. A message match shows a snippet under the thread name.

Open **Bot settings → Advanced** to set a provider and model for future assignments, or switch **Memory** on or off for that bot. **Reset provider and model** returns to automatic selection when saved. Existing chats keep their model. Turning Memory off stops saving and lookup for that bot, and hides its earlier memories until you switch it back on.

## Ask other bots

Type **@** in Chief or a bot chat and choose a face. Type part of the name to narrow the list. Use **All mentions** to search BB resources. From the first bot, press Up then Enter to get there by keyboard. With several bots selected you can **Save team**. Next time choose the team by name and check the individual recipients before sending. To update it, select the new group, open the team editor and explicitly replace its members. Saving a team never sends a message.

The sent message gives each selected bot its own task. Choose up to ten files separately for each recipient. Private results open in their own chat. If the bot left the team, **Open chat** goes to the original conversation. If CrystalBot cannot check privacy, **Retry** checks again without sending another task. Check **Earlier requests** before repeating a handoff.

## Chat with a bot

Each bot has a **main chat** and separate **task** chats. Click a bot’s name in the roster or search results to open its main chat; a task that is running or asking a question never changes where the name goes. The first time, a bot with one chat of its own uses it as the main chat; a bot with none opens a **Main chat** composer; a bot with several asks you to pick one on its page (**Use as main chat**). If the main chat is archived or moved, the page says so and lets you pick another or start a new one. Nothing is archived or merged.

Each bot row is just its avatar and name. A small dot after the name means something is waiting to be checked in any of its chats: amber for a live question or approval, blue for an unread result. A green dot on the avatar means it is working. Tap the name to reach the waiting chat. Choose **New task** on the bot profile to start an independent task chat. The profile lists the main chat (labelled) and every task; each opens its own chat with its own composer, stop button and model control. Use the bot-page button in the chat header to open its profile. The profile puts current work, recent results and active chats first; archived chats have a separate disclosure. Open **Bot settings** on the profile. Describe the bot’s role in one line under **Name and role**. Under **Skills**, put its personal role skill first so the bot reads it on every task.

Use BB’s composer model picker to change the open chat. On the same harness it changes the model in place through a guarded switch; if the chat is busy, has queued messages or has an open question, it says why and puts the picker back, leaving the draft alone. When you pick another harness in an unassigned standalone chat without pending restrictions, bb keeps the new model and source link for **New thread**. Otherwise CrystalBot asks bb to put the picker back. Chief continues automatically in a linked thread with recent context and the previous messages above. Pending batch reports follow this continuation. Bot chats and other guarded chats offer **Continue on …**: a new linked chat with recent context passed, earlier messages shown above and your draft carried over (the earlier chat is cleared only if you haven't changed it since). Other chats wait while helper work is due to report. While the picker is still on the other harness, a send starts bb's own handoff, a separate chat that isn't linked; the composer says so, and **Exit handoff** keeps you in this chat. **Ask Chief** sits in the composer's **+** menu in a bot’s chat. It sends your request to the current Chief with a link to the chat, steers a busy Chief when supported and keeps a retry ID until the response is confirmed in this tab. If BB refused the request before sending, correct it and send again. If delivery is uncertain, check the Chief chat and queue. Only after confirming it never arrived, reopen Ask Chief and reword the request. When tab storage is unavailable and the same words were already sent, use **Send as new request** only for an intentional repeat.

Each chat on a bot's page, archived and older ones included, has a **⋯** menu: bb's own Rename, Pin, Archive and Delete (Delete asks first, in bb's own confirmation), **Add to team as…** to move it to another bot, and **Make main chat**. Pin keeps a chat at the top of the sidebar; the main chat is the one that opens when you tap the bot. A task, a helper inside another chat, an archived chat or the current main chat shows **Make main chat** greyed with the reason. If bb refuses the change anyway, the bot's page opens and says why, with **Try again** and **Dismiss**. A chat bb can no longer find shows "Not found in bb" instead of a menu. The same menu is on chats in the Full sidebar.

## The Chief and its activity

The sidebar shows one Chief and nothing under it. **Activity** is in the Chief's **Bot settings** (tap the Chief twice, or use the bot-page button in its chat header, then open Bot settings): **Open activity** shows the Chief's helpers (anything that needs you first) and its earlier chats from model switches, each with **Bring back**. Earlier chats' messages also stay above the current Chief chat. In CrystalBot the helpers card above the Chief's composer only appears while a helper needs you; Full mode keeps it.

## The CrystalBot sidebar

Search occupies the BB rail header in place of New thread. Use **+** beside Your bots to add a bot. The BB sidebar toggle and history controls stay available.

## Open a result beside chat

In CrystalBot, a finished helper’s result card shows recognized PDF, image, Markdown and GitHub pull request links from the helper’s latest reply. Add an explicit link when the result lives elsewhere. Use the helper’s workspace-relative path, a path relative to its thread storage, or an HTTP(S) URL.

```text
::agent-result{thread="thr_abc123" file="reports/status.md" label="Status report"}
::agent-result{thread="thr_abc123" storage="brief.pdf" label="Project brief"}
::agent-result{thread="thr_abc123" url="https://github.com/owner/repo/pull/12"}
```

Select a result to open the right panel while the chat stays available. The panel overlays chat on compact screens. Close it with **×** or the panel toggle. For hosted previews that require sign-in or block embedding, use **Open original**.

### A bot’s look

Open a bot’s page, then **Bot settings → Advanced**. Colour offers nine shell palettes and a custom colour. Shape has seven live previews. Resting expression offers Idle, Curious, Working, Needs you, Done, Loved it, Sleepy and Oops. Tap a preview to save it for that bot. Active work, alerts and results still choose their own eyes automatically. The mood preview lets you check those states without changing the saved face. The Chief has the same choices. Uploaded character images keep working; choose **Default bot** to show the shell again.

The CLI uses the same saved fields: `bb team role update Builder --shape antenna --eyes curious --color copper`. `--shape default` restores the round body.
