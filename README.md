# CrystalBot

**A cozy workspace for your AI team.**

CrystalBot is a plugin for [BB](https://getbb.app/) that puts your agents and their threads in one sidebar. Tell Chief what you want, then take a back seat. Chief hands out the work and brings the results back to your chat.

[![Chief coordinating three helpers in the Running widget against a rainy evening wallpaper](screenshots/kyoto.jpg)](screenshots/kyoto.jpg)

[Get started](#install-crystalbot) · [Meet the team](#one-request-three-threads) · [Explore the gallery](screenshots/README.md)

## One request, three threads

> Plan a rainy Sunday in Kyoto for me. A quiet walk, good coffee and somewhere to read. Can you make a little guide with a map?

Researcher looks for cafés, Designer maps the walk, and Writer drafts the guide. Each agent works independently in its own thread. You can leave them to it or open the sidebar and jump straight into a conversation.

[![Researcher’s café and bookshop threads in the glass sidebar over a snowy evening](screenshots/reading.jpg)](screenshots/reading.jpg)

## Check in when you like

Click the number on the right to open [**Running**](screenshots/running.jpg). See who’s working on each request and how long they’ve been at it. Here, Researcher has found two cafés while Designer and Writer are still working.

[![Two café picks and two helpers still working, with rain falling beyond the veranda](screenshots/veranda.jpg)](screenshots/veranda.jpg)

An amber dot means a bot needs you. A blue dot means a result is ready to read.

## Back in Chief’s chat

The whole morning fits in one reply, from the first espresso to a long lunch with a book. The route includes a covered shortcut in case the rain picks up.

[![Chief’s Kyoto guide and both walking routes against a rain-streaked window](screenshots/window-guide.jpg)](screenshots/window-guide.jpg)

## Make it yours

Open **CrystalBot settings** from the bot sidebar. Scroll through General and Bots on one page or jump straight to either section. Under **General**, turn Glass on or off and choose where it appears. Under **Bots**, pick a bot and open **Wallpaper**. Try **Clear**, **Soft**, or **Rich**, adjust tint and opacity, then choose **Done**. With a photo, **Clear** sets both tint and opacity to 0%. Without a photo, the presets change only the tint.

Bots keep their eyes open while they work and doze off when idle. On a bot’s profile, choose a shape, eye color, and expression in **Advanced**, or open **Change avatar** to upload an anime portrait of your own.

[![Change avatar with a collection of custom characters against an orange sunset](screenshots/portraits.jpg)](screenshots/portraits.jpg)

[Explore the gallery](screenshots/README.md) · [Bot shapes](screenshots/shapes.jpg) · [Glass settings](screenshots/blue.jpg)

*Captured in BB with a scripted example team. The snow and rainy window scenes show the included Clear preset. The wallpapers, portraits, and AppleGothic font are personal touches you can add separately.*

## Install CrystalBot

You’ll need [BB](https://getbb.app/) 0.52 or later with the `bb` command on your path, Node.js 22 or later, and npm. Connect an AI provider in BB. CrystalBot runs locally and needs no separate account.

Clone this repository or download and unzip it. Open a terminal in the project folder and run the following commands.

```sh
npm ci
npm run build
bb plugin install .
```

Confirm the installation. The first build may download BB’s build tools. If you’re new to BB, finish the welcome screens and Chief will open. Try the Kyoto prompt above, or ask Chief to help with a project of your own.

<details>
<summary>Development and package checks</summary>

Run `npm run check`, `npm test`, and `npm run build`. The build produces `dist/server.js` and `dist/app.js`.

Packaging with `npm pack` runs a privacy scan and requires Python 3. Set `CRYSTALBOT_PERSONAL_TERMS` to a JSON array of additional terms to check.

</details>

## Workflow recipes

Use `execution-loop` to draft and verify an answer, `self-improvement-loop` to learn from completed work, or `unblocking-loop` to decide whether a stalled task needs action. See the [commands and required roles](skills/crystalbot-team/SKILL.md#workflow-recipes).

## License

CrystalBot’s code and documentation are licensed under the [Apache License 2.0](LICENSE).

Third-party artwork shown in the screenshots, including wallpapers and avatar portraits, is excluded from this license. Rights remain with the respective owners.
