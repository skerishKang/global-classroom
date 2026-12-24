#!/usr/bin/env bash
# Builds and installs the Global Classroom API server.
# Dry run by default; only --apply changes anything. Never starts, enables or
# restarts a service, and never touches the tunnel configuration.
set -euo pipefail
umask 022
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_root=$(cd -- "$here/../../.." && pwd)
apply=0
while (($#)); do
  case "$1" in
    --apply) apply=1; shift ;;
    --dry-run) apply=0; shift ;;
    --source-root) source_root=${2:?source root required}; shift 2 ;;
    *) echo 'GC_API_INSTALL=INVALID_ARGUMENT' >&2; exit 2 ;;
  esac
done

# Overridable for tests only.
app=${GC_INSTALL_APP:-/opt/padiem/global-classroom-api}
unit_dir=${GC_INSTALL_UNIT_DIR:-/etc/systemd/system}
service_user=${GC_INSTALL_USER:-global-classroom-api}
node_bin=${GC_INSTALL_NODE:-/usr/local/bin/node}
npm_bin=${GC_INSTALL_NPM:-npm}
systemctl_bin=${GC_INSTALL_SYSTEMCTL:-systemctl}
# Shared by every deployment on this host.
lock_file=${GC_DEPLOY_LOCK:-/run/lock/padiem-com2-deploy.lock}
unit=global-classroom-api.service

if (( ! apply )); then
  printf '%s\n' 'GC_API_INSTALL=DRY_RUN' "APP_ROOT=$app" "UNIT=$unit" "NODE_BIN=$node_bin" \
    'START_SERVICE=NO' 'ENABLE_SERVICE=NO' 'TUNNEL_CHANGE=NO'
  exit 0
fi

fail() { echo "GC_API_INSTALL=$1" >&2; exit 1; }
[[ ${EUID} -eq 0 ]] || fail ROOT_REQUIRED
# autodeploy.sh already holds the lock when it calls this script.
if [[ ${GC_DEPLOY_LOCK_HELD:-0} != 1 ]]; then
  exec 9>"$lock_file" || fail DEPLOY_LOCK_UNAVAILABLE
  flock -w 300 9 || fail DEPLOY_LOCKED
fi
for path in package.json package-lock.json scripts/build-server.mjs server/index.ts netlify/functions functions/_lib; do
  [[ -e "$source_root/$path" ]] || fail "SOURCE_MISSING path=$path"
done
[[ -x "$node_bin" ]] || fail NODE_MISSING
"$node_bin" -e 'const[m,i]=process.versions.node.split(".").map(Number);process.exit(m>22||(m===22&&i>=13)?0:1)' || fail NODE_TOO_OLD
command -v "$npm_bin" >/dev/null || fail NPM_MISSING

# Build in a private copy. The running service is untouched until the build has passed.
build=$(mktemp -d)
trap 'rm -rf -- "$build"' EXIT
mkdir -p "$build/netlify" "$build/functions" "$build/scripts"
cp "$source_root/package.json" "$source_root/package-lock.json" "$build/"
cp -r "$source_root/server" "$build/server"
cp -r "$source_root/netlify/functions" "$build/netlify/functions"
cp -r "$source_root/functions/_lib" "$build/functions/_lib"
cp "$source_root/scripts/build-server.mjs" "$build/scripts/"
export PATH="$(dirname -- "$node_bin"):$PATH"
(cd "$build" && "$npm_bin" ci --ignore-scripts --no-audit --no-fund) || fail NPM_CI_FAILED
(cd "$build" && "$node_bin" scripts/build-server.mjs "$build/server.mjs") || fail BUILD_FAILED
env -i "$node_bin" --no-warnings "$build/server.mjs" --preflight || fail PREFLIGHT_FAILED

if ! getent passwd "$service_user" >/dev/null; then
  useradd --system --user-group --home-dir "$app" --shell /usr/sbin/nologin "$service_user"
fi
install -d -m 0755 "$app"
# Replace by rename, so a running process never sees a half-written file.
install -m 0644 "$build/server.mjs" "$app/server.mjs.new"
mv -f "$app/server.mjs.new" "$app/server.mjs"
install -m 0644 "$here/$unit" "$app/$unit"
if [[ ! -e "$app/.env" ]]; then install -m 0600 "$here/.env.example" "$app/.env"; fi
chown root:root "$app" "$app/server.mjs" "$app/$unit" "$app/.env"
chmod 0600 "$app/.env"
install -m 0644 "$here/$unit" "$unit_dir/$unit"
"$systemctl_bin" daemon-reload
printf '%s\n' 'GC_API_INSTALL=PASS' "NODE_BIN=$node_bin" 'START_SERVICE=NO' 'ENABLE_SERVICE=NO' 'TUNNEL_CHANGE=NO'
