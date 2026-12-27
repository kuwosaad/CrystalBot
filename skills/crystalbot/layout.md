# Layout checklist

- Use a BB thread list provider. Put `data-classic-sidebar` on the root for glass.
- Keep `data-agent` (bot name), `data-avatar-mood`, `data-trailing-dot` and `data-simple-tools` so the folded Focus rail can find faces, dots and tools. Listen for `focus-layout:search` and focus search.
- Record `sidebar.threadListProvider`. If it is `__automatic__`, first run `bb settings ui set sidebar.threadListProvider running-threads-plus/running-first-plus`. Automatic chooses by plugin id, so installation alone could switch layouts.
- After installation run `bb settings ui set sidebar.threadListProvider crystal-<name>/<list-id>`. Check the actual sidebar after every change. BB silently accepts wrong ids.
- On a crash BB shows its plain list (`thread-list/thread-list`). Restore `running-threads-plus/running-first-plus` for CrystalBot. To undo, disable the creation before restoring an automatic selection.
