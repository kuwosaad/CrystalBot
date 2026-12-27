#!/usr/bin/env bash
# A throwaway bb (server + host daemon) on its own ports and data folder, for
# trying plugin UI changes without touching the user's real bb. Nothing opens on
# screen; look at it with shot.mjs.
#
#   isolated-bb.sh start [dir] [port]   start server on port, daemon on port+1
#   isolated-bb.sh bb [args…]           run the bb CLI against it (checks it is the isolated one)
#   isolated-bb.sh url                  print its address
#   isolated-bb.sh stop                 stop only this instance's processes: ones using its data folder (keeps the folder)
#
# Defaults: dir /tmp/hotz-ui-bb, port 51263. Export BB_ISO_DIR / BB_ISO_PORT so
# every call targets the same instance. Set BB_ISO_TTL_SECONDS before start
# to override the two-hour lifetime. Delete the folder yourself after stop.
set -uo pipefail
DIR="${BB_ISO_DIR:-/tmp/hotz-ui-bb}"
PORT="${BB_ISO_PORT:-51263}"
DIST="${BB_DIST:-/Applications/bb.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app/dist}"
cmd="${1:-}"; shift || true
if [ "$cmd" = start ]; then DIR="${1:-$DIR}"; PORT="${2:-$PORT}"; fi

die() { echo "isolated-bb: $*" >&2; exit 1; }

# True path: symlinks and .. resolved, even for parts that don't exist yet.
canonical() { python3 -I -c 'import os, sys; print(os.path.realpath(os.path.abspath(sys.argv[1])))' "$1"; }

# the user's real bb: server 38886, daemon 38887, plus whatever this shell's bb points at. Never touch them.
live_ports() {
  echo 38885 38886 38887
  if [ -n "${BB_HOST_DAEMON_PORT:-}" ]; then echo "$BB_HOST_DAEMON_PORT"; fi
  if [ -n "${BB_SERVER_URL:-}" ]; then echo "${BB_SERVER_URL##*:}" | tr -dc '0-9'; echo; fi
}
guard() {
  case "$PORT" in ''|0*|??????*|*[!0-9]*) die "port must be a number, got '$PORT'";; esac
  [ "$PORT" -lt 65535 ] || die "invalid port"
  for live in $(live_ports); do
    if [ "$PORT" = "$live" ] || [ "$((PORT + 1))" = "$live" ]; then
      die "refusing port $PORT: it or its daemon port $((PORT + 1)) is $live, one of the user's real bb ports"
    fi
  done
  # Resolve the folder before anything is written or launched, so a symlink or
  # ../ alias of ~/.bb can't slip through. Refuse ~/.bb, anything inside it, and
  # any folder that contains it (e.g. $HOME or /).
  [ -n "$DIR" ] || die "empty data folder"
  case "$DIR" in *[[:space:]]*) die "data folder must not contain spaces: '$DIR'";; esac
  local requested="$DIR" live
  DIR="$(canonical "$DIR")" || die "cannot resolve '$requested'"
  for live in "$HOME/.bb" ${BB_DATA_DIR:+"$BB_DATA_DIR"}; do
    live="$(canonical "$live")" || die "cannot resolve $live"
    case "$DIR/" in "$live/"*) die "refusing data folder '$requested': it resolves to $DIR, which is the user's real bb data";; esac
    case "$live/" in "$DIR/"*) die "refusing data folder '$requested': it resolves to $DIR, which contains the user's real bb data";; esac
  done
  case "$DIR" in /private/tmp/*|/tmp/*|/private/var/folders/*/*/T/*|/var/folders/*/*/T/*) ;;
    *) die "refusing data folder '$requested' (resolves to $DIR): use a folder under /tmp";; esac
}
guard   # every subcommand, before anything else (DIR is canonical from here on)
STATE="$DIR/isolated-bb.state"

CLEAN_ENV=(-u BB_SERVER_URL -u BB_PROJECT_ID -u BB_THREAD_ID -u BB_THREAD_TOKEN -u BB_ENVIRONMENT_ID -u BB_HOST_DAEMON_PORT "BB_DATA_DIR=$DIR")
clean_env() { env "${CLEAN_ENV[@]}" "$@"; }
raw_bb() { clean_env BB_SERVER_URL="http://127.0.0.1:$PORT" node "$DIST/bb.js" "$@"; }
listening() { lsof -ti "tcp:$1" -sTCP:LISTEN >/dev/null 2>&1; }
is_isolated() { [ "$(raw_bb settings show --json 2>/dev/null | jq -r .dataDir 2>/dev/null)" = "$DIR" ]; }

# A process belongs to this instance only if it uses exactly this data folder:
# one of its arguments is the folder or a path inside it, or it has a file open
# inside it. Paths are compared whole (the folder itself, or folder + "/"), so
# /tmp/a never claims /tmp/a-other. bb's server and daemon spawn detached
# children (re-parented to launchd); pid trees alone miss them.
inside_dir() { [ "$1" = "$DIR" ] || case "$1" in "$DIR"/*) true;; *) false;; esac; }
uses_dir() {
  local pid="$1" arg path
  for arg in $(ps -o command= -p "$pid" 2>/dev/null | tr ' =' '\n\n'); do
    inside_dir "$arg" && return 0
  done
  while IFS= read -r path; do
    inside_dir "${path#n}" && return 0
  done < <(lsof -nP -Fn -p "$pid" 2>/dev/null | grep '^n/')
  return 1
}
on_live_port() {
  local live
  for live in $(live_ports); do
    lsof -nP -a -p "$1" -iTCP:"$live" -sTCP:LISTEN >/dev/null 2>&1 && return 0
  done
  return 1
}
descendants() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do descendants "$child"; echo "$child"; done
}
our_pids() {
  local candidates pid
  candidates="$(sed -n 's/^[A-Z]*_PID=//p' "$STATE" 2>/dev/null) $(lsof -ti "tcp:$STATE_PORT" -sTCP:LISTEN 2>/dev/null) $(lsof -ti "tcp:$((STATE_PORT + 1))" -sTCP:LISTEN 2>/dev/null) $(pgrep -f 'bb-app/' 2>/dev/null)"
  for pid in $(echo $candidates | tr ' ' '\n' | sort -u); do
    [ "$pid" = "$$" ] && continue
    on_live_port "$pid" && continue          # never the user's real bb, whatever else matches
    if uses_dir "$pid"; then echo "$pid"; descendants "$pid"; fi
  done | sort -u
}

case "$cmd" in
  start)
    ttl="${BB_ISO_TTL_SECONDS:-7200}"
    [[ "$ttl" =~ ^[1-9][0-9]{0,8}$ ]] || die "BB_ISO_TTL_SECONDS must be a positive integer (up to 9 digits)"
    mkdir -p "$DIR" || die "cannot create $DIR"
    [ -f "$STATE" ] && die "$STATE exists: an instance may still run. Run stop first."
    listening "$PORT" && die "port $PORT is already in use by something else; pick another port"
    listening "$((PORT + 1))" && die "port $((PORT + 1)) is already in use by something else; pick another port"
    watch="$(canonical "$(dirname "$0")/isolated-lifetime.mjs")"
    [ -f "$watch" ] || die "missing lifetime guard"
    folder="$(python3 -I -c 'import os,sys; s=os.stat(sys.argv[1]); print(f"{s.st_dev}:{s.st_ino}")' "$DIR")" || die "cannot identify data folder"
    lifetime=("BB_ISO_FOLDER=$folder" "BB_ISO_TTL_SECONDS=$ttl" "BB_ISO_DEADLINE=$((($(date +%s) + ttl) * 1000))"
      "BB_ISO_OLD_OPTIONS=${NODE_OPTIONS:-}" "NODE_OPTIONS=--import=\"$watch\" ${NODE_OPTIONS:-}")
    env "${CLEAN_ENV[@]}" "${lifetime[@]}" node "$DIST/bb-server.js" --data-dir "$DIR" --server-bind-host 127.0.0.1 --server-port "$PORT" </dev/null >"$DIR/server.out" 2>&1 &
    server_pid=$!
    printf 'PORT=%s\nSERVER_PID=%s\nDAEMON_PID=\n' "$PORT" "$server_pid" >"$STATE"
    for _ in $(seq 1 60); do kill -0 "$server_pid" 2>/dev/null || die "server exited"; curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null && break; sleep 0.5; done
    is_isolated || die "server on $PORT does not report data folder $DIR. Run stop."
    # A fresh data folder needs `join` to enroll the daemon; plain start fails with "Not enrolled".
    env "${CLEAN_ENV[@]}" "${lifetime[@]}" node "$DIST/bb-host-daemon.js" join --server-url "http://127.0.0.1:$PORT" --host-daemon-port "$((PORT + 1))" </dev/null >"$DIR/daemon.out" 2>&1 &
    daemon_pid=$!
    printf 'PORT=%s\nSERVER_PID=%s\nDAEMON_PID=%s\n' "$PORT" "$server_pid" "$daemon_pid" >"$STATE"
    for _ in $(seq 1 60); do kill -0 "$daemon_pid" 2>/dev/null || die "daemon exited"; grep -q "is ready" "$DIR/daemon.out" 2>/dev/null && break; sleep 0.5; done
    grep -q "is ready" "$DIR/daemon.out" 2>/dev/null || echo "isolated-bb: daemon not ready yet; see $DIR/daemon.out" >&2
    # Skip first-run onboarding so the sidebar shows straight away.
    raw_bb settings show --json \
      | jq -ce '.generalSettings | .onboardingCompletedAt = (now|todateiso8601) | .telemetryEnabled = false' \
      | curl -fsS -X PUT -H 'content-type: application/json' -d @- "http://127.0.0.1:$PORT/api/v1/settings/general" >/dev/null \
      || echo "isolated-bb: could not skip onboarding (continuing)" >&2
    echo "Isolated bb ready at http://127.0.0.1:$PORT (data $DIR, server pid $server_pid, daemon pid $daemon_pid)"
    ;;
  bb)
    [ -f "$STATE" ] || die "no instance recorded in $DIR (run start, and export BB_ISO_DIR/BB_ISO_PORT)"
    grep -qx "PORT=$PORT" "$STATE" || die "$STATE was started on another port than $PORT"
    is_isolated || die "server on $PORT does not report data folder $DIR; refusing"
    raw_bb "$@"
    ;;
  url) echo "http://127.0.0.1:$PORT" ;;
  stop)
    # Best effort and complete: no step below may abort the rest.
    [ -f "$STATE" ] || die "no instance recorded in $DIR; nothing of ours to stop"
    STATE_PORT="$(sed -n 's/^PORT=//p' "$STATE")"
    targets="$(our_pids | tr '\n' ' ')"
    for pid in $targets; do kill -TERM "$pid" 2>/dev/null || true; done
    for _ in $(seq 1 20); do
      alive=""
      for pid in $targets; do if kill -0 "$pid" 2>/dev/null; then alive="$alive $pid"; fi; done
      [ -z "$alive" ] && break
      sleep 0.5
    done
    for pid in $targets; do if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi; done
    sleep 0.3
    left=""
    for pid in $targets; do if kill -0 "$pid" 2>/dev/null; then left="$left $pid"; fi; done
    rm -f "$STATE"
    [ -n "$left" ] && die "still running:$left"
    if listening "$STATE_PORT"; then echo "isolated-bb: port $STATE_PORT is in use by a process this script did not start; left alone" >&2; fi
    echo "Stopped isolated bb on port $STATE_PORT (killed:${targets:- nothing}). Folder kept: $DIR. Remove it with: rm -rf $DIR"
    ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
