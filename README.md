# CrystalBot

CrystalBot organizes bots and their conversations in BB. It runs locally on your computer.

## Install

You need [BB](https://getbb.app/) 0.52 or later with its CLI on your PATH, Node.js 22 or later, npm, and Python 3 for the package privacy check. To run an AI task, configure a supported provider in BB.

The first BB build may download its build toolchain. From a clean checkout, install dependencies and build:

```sh
npm ci
npm run build
bb plugin install .
```

Open BB and select CrystalBot. The built plugin uses `dist/server.js` and `dist/app.js`.

## Your first task

Open Chief in CrystalBot, describe a small task in a project you can access, and send it. Follow the conversation and review any proposed changes before accepting them. Provider availability and sign-in are managed by BB.

## Development

Run `npm run check`, `npm test`, and `npm run build`. `npm pack` runs a privacy scan on the package before producing it. To include additional personal markers in that scan, set `CRYSTALBOT_PERSONAL_TERMS` to a JSON array of terms. This repository is private and is not configured for publication.
