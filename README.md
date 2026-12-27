# CrystalBot

CrystalBot organizes bots and their conversations in BB. It runs locally on your computer.

## Install

Install [BB](https://getbb.app/) and configure a supported AI provider in BB. Build the plugin from this repository:

```sh
npm install
npm run build
bb plugin install .
```

Open BB and select CrystalBot. The built plugin uses `dist/server.js` and `dist/app.js`.

## Your first task

Open Chief in CrystalBot, describe a small task in a project you can access, and send it. Follow the conversation and review any proposed changes before accepting them. Provider availability and sign-in are managed by BB.

## Development

Run `npm run check`, `npm test`, and `npm run build`. `npm pack` runs a privacy scan on the package before producing it. To include additional personal markers in that scan, set `CRYSTALBOT_PERSONAL_TERMS` to a JSON array of terms. This repository is private and is not configured for publication.
