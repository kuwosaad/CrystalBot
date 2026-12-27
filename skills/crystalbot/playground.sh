#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
helper="$here/isolated-bb.sh"
[[ -f "$helper" ]] || helper="$here/../liquid-ui-customization/scripts/isolated-bb.sh"
export BB_ISO_PORT=51263 BB_ISO_TTL_SECONDS=7200
iso() { bash "$helper" "$@"; }
die() { echo "$*" >&2; exit 1; }
iso url >/dev/null # apply live path and port checks first
if [[ ${1:-} == start ]]; then
  [[ -z ${BB_ISO_DIR:-} ]] || die "Unset BB_ISO_DIR for a fresh playground"
  BB_ISO_DIR=$(mktemp -d /tmp/crystal-play.XXXXXXXX)
  export BB_ISO_DIR
  echo "export BB_ISO_DIR=$BB_ISO_DIR"
  iso url >/dev/null
  touch "$BB_ISO_DIR/.crystal-play"
else
  [[ ${BB_ISO_DIR:-} =~ ^/tmp/crystal-play\.[a-zA-Z0-9]{8}$ && ! -L "$BB_ISO_DIR" && -O "$BB_ISO_DIR" && -f "$BB_ISO_DIR/.crystal-play" ]] || die "Set BB_ISO_DIR from start"
fi
stop() {
  if [[ -f "$BB_ISO_DIR/isolated-bb.state" ]]; then iso stop || return 1; fi
  python3 -I -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$BB_ISO_DIR"
}
case "$1" in
  start)
    trap stop EXIT
    iso start
    root=${2:-"$here/../.."}
    [[ $(jq -r .name "$root/package.json") == bb-plugin-running-threads-plus && -f "$root/dist/server.js" ]]
    mkdir "$BB_ISO_DIR/crystal"
    cp -R "$root"/{package.json,dist,skills,icon.svg,server.ts,app.tsx,src,plugins,loop-recipes} "$BB_ISO_DIR/crystal/"
    ln -s "$(cd "$root/node_modules" && pwd -P)" "$BB_ISO_DIR/crystal/node_modules"
    iso bb plugin install "$BB_ISO_DIR/crystal" --yes
    iso bb settings ui set sidebar.threadListProvider running-threads-plus/running-first-plus
    for role in Chief Builder Researcher Designer; do
      # Defer beyond the instance lifetime and discard immediately.
      id=$(iso bb thread spawn --project proj_personal --title "$role ideas" --prompt Sample --send-at 7d --json | jq -er .id)
      msg=$(iso bb thread queue list "$id" --json | jq -er '.[0].id')
      iso bb thread queue delete "$id" "$msg"
      if [[ $role == Chief ]]; then iso bb team chief set "$id"
      else iso bb team assign "$id" "$role" --create; fi
    done
    # Only this fresh temporary DB. BB's CLI cannot create completed turns.
    iso bb settings show --json >/dev/null
    sqlite3 -bail "$BB_ISO_DIR/bb.db" <<'SQL'
.timeout 5000
BEGIN;
UPDATE threads SET status='idle', created_at=created_at-3600000,
  last_read_at=CASE WHEN title='Chief ideas' THEN latest_attention_at END
  WHERE title IN ('Chief ideas','Builder ideas','Researcher ideas','Designer ideas');
INSERT INTO pending_interactions(id,thread_id,provider_id,provider_thread_id,provider_request_id,status,payload,created_at,updated_at)
SELECT 'sample',id,provider_id,id,'sample','pending',
  '{"kind":"user_question","questions":[{"allowFreeText":true,"multiSelect":false,"id":"colour","prompt":"Which colour should we use?"}]}',
  updated_at,updated_at FROM threads WHERE title='Designer ideas';
COMMIT;
SQL
    # Render a sky and a robot face locally. Use the same save APIs as the UI.
    (
      cd "$BB_ISO_DIR"
      python3 -I - <<'PY'
def picture(name, pixel):
    with open(name+'.ppm','wb') as out:
        out.write(b'P6\n128 128\n255\n')
        for y in range(128):
            for x in range(128):
                out.write(bytes(pixel(x, y)))
picture('sky', lambda x,y: (45+y, 84+x//2, 170+y//2))
picture('bot', lambda x,y: (100,242,255) if (abs(x-64)-24)**2+(y-62)**2 < 130 else (22,35,63))
PY
      for pic in sky bot; do sips -s format jpeg "$pic.ppm" --out "$pic.jpg" >/dev/null; done
      jq -n --arg image "data:image/jpeg;base64,$(base64 < sky.jpg | tr -d '\n')" \
        '{botId:"Chief",scope:"all",expectedRevision:"0",wallpaper:{$image,seed:"210,40,30,40",dim:10,matchColors:true}}' > sky.json
      jq -n --arg ref "data:image/jpeg;base64,$(base64 < bot.jpg | tr -d '\n')" '{role:"Builder",$ref}' > bot.json
      iso bb plugin rpc call running-threads-plus setWallpaper --input-file "$BB_ISO_DIR/sky.json" --json >/dev/null
      iso bb plugin rpc call running-threads-plus setRoleAvatar --input-file "$BB_ISO_DIR/bot.json" --json >/dev/null
    )
    trap - EXIT
    iso url ;;
  add)
    id=$(jq -er '.name | select(test("^bb-plugin-crystal-[a-z0-9-]+$")) | sub("^bb-plugin-";"")' "$2/package.json")
    copy=$(mktemp -d "$BB_ISO_DIR/$id.XXXXXXXX")
    rsync -a --exclude=.git --exclude=node_modules --exclude=dist "$2/" "$copy/"
    ln -s "$(cd "$2/node_modules" && pwd -P)" "$copy/node_modules"
    iso bb plugin install "$copy" --yes
    iso bb plugin reload "$id"
    iso url ;;
  shot)
    iso bb settings show --json >/dev/null
    shot="$here/scripts/shot.mjs"
    [[ -f "$shot" ]] || shot="$(dirname "$helper")/shot.mjs"
    [[ $2 == dark || $2 == light ]] || die "Use shot light|dark file.png"
    node "$shot" "${@:4}" --url "$(iso url)" --scheme "$2" --out "$3" ;;
  url) iso url ;;
  stop) stop ;;
  *) die "Use start [built CrystalBot folder], add <built creation folder>, url or stop" ;;
esac
