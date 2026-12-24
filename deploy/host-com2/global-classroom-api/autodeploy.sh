#!/usr/bin/env bash
# Global Classroom API auto-deploy, called by a 10 minute timer.
#
#   global-classroom-api-autodeploy status
#   global-classroom-api-autodeploy approve <40 character main SHA>
#   global-classroom-api-autodeploy run
#
# run: lock -> fetch main -> compare with the installed SHA -> require an approval
# mark for exactly that SHA -> back up -> build and install -> restart -> verify.
# A failed verification restores the backup, and that SHA is not tried again.
# No secret value is read or printed here.
set -euo pipefail
umask 022

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '%s %s\n' "$(now)" "$*"; }

app=${AUTODEPLOY_APP:-/opt/padiem/global-classroom-api}
state_dir=${AUTODEPLOY_STATE_DIR:-/var/lib/global-classroom-api-autodeploy}
remote=${AUTODEPLOY_REMOTE:-https://github.com/skerishKang/global-classroom.git}
branch=main
repo=$state_dir/repo
state_file=$state_dir/state.json
backup_dir=$state_dir/backups
approved_dir=$state_dir/approved
# Shared by every deployment on this host, and by install.sh.
lock_file=${GC_DEPLOY_LOCK:-/run/lock/padiem-com2-deploy.lock}
unit=global-classroom-api.service
unit_dir=${GC_INSTALL_UNIT_DIR:-/etc/systemd/system}
base_url=${AUTODEPLOY_BASE_URL:-http://127.0.0.1:8796}
observe_seconds=${AUTODEPLOY_OBSERVE_SECONDS:-60}
retries=${AUTODEPLOY_RETRIES:-10}
retry_sleep=${AUTODEPLOY_RETRY_SLEEP:-3}
keep_backups=5
node_bin=${AUTODEPLOY_NODE:-/usr/local/bin/node}
systemctl_bin=${AUTODEPLOY_SYSTEMCTL:-systemctl}
install_sh=${AUTODEPLOY_INSTALL_SH:-$repo/deploy/host-com2/global-classroom-api/install.sh}

state_read() {
  "$node_bin" -e '
    try {
      const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]];
      process.stdout.write(v == null ? "" : String(v));
    } catch {}
  ' "$state_file" "$1"
}

state_write() {
  "$node_bin" -e '
    const fs = require("fs");
    const [file, ...pairs] = process.argv.slice(1);
    let s = {};
    try { s = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    for (const p of pairs) {
      const i = p.indexOf("=");
      s[p.slice(0, i)] = p.slice(i + 1) || null;
    }
    fs.writeFileSync(file + ".tmp", JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  ' "$state_file" last_checked_at="$(now)" "$@"
}

command=${1:-run}
case "$command" in
  status)
    if [[ -f "$state_file" ]]; then cat "$state_file"; else echo '{}'; fi
    exit 0 ;;
  approve)
    sha=${2:-}
    if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then log 'AUTODEPLOY=FAIL stage=approve reason=sha_required'; exit 2; fi
    install -d -m 0700 "$approved_dir"
    now > "$approved_dir/$sha"
    log "AUTODEPLOY=APPROVED sha=$sha"
    exit 0 ;;
  run) ;;
  *) log "AUTODEPLOY=FAIL stage=unknown_command"; exit 2 ;;
esac

install -d -m 0755 "$state_dir"
install -d -m 0700 "$backup_dir"
exec 9>"$lock_file" || { log 'AUTODEPLOY=FAIL stage=lock_unavailable'; exit 1; }
if ! flock -n 9; then log 'AUTODEPLOY=SKIPPED reason=locked'; exit 0; fi

if [[ ! -d "$repo/.git" ]]; then
  git clone --quiet --no-checkout "$remote" "$repo" || { log 'AUTODEPLOY=FAIL stage=clone'; exit 1; }
fi
git -C "$repo" fetch --quiet --prune origin "+refs/heads/$branch:refs/remotes/origin/$branch" \
  || { log 'AUTODEPLOY=FAIL stage=fetch'; exit 1; }
target=$(git -C "$repo" rev-parse --verify "refs/remotes/origin/$branch^{commit}")

installed=$(state_read installed_sha)
if [[ -z "$installed" ]] || ! git -C "$repo" cat-file -e "${installed}^{commit}" 2>/dev/null; then
  # Never guess the starting point; a person records it after the first installation.
  log 'AUTODEPLOY=FAIL stage=installed_sha_missing_or_unknown'
  exit 1
fi
if [[ "$target" == "$installed" ]]; then
  state_write result=installed failed_stage=
  log "AUTODEPLOY=NOOP reason=same_sha sha=$target"
  exit 0
fi
if [[ "$(state_read rolled_back_sha)" == "$target" ]]; then
  state_write
  log "AUTODEPLOY=SKIPPED reason=rolled_back_same_sha sha=$target"
  exit 0
fi

# Screen-only commits do not change the API server.
if git -C "$repo" diff --quiet "$installed" "$target" -- \
  server netlify/functions functions/_lib scripts/build-server.mjs package.json package-lock.json \
  deploy/host-com2/global-classroom-api/install.sh deploy/host-com2/global-classroom-api/global-classroom-api.service; then
  state_write installed_sha="$target" result=skipped failed_stage=
  log "AUTODEPLOY=SKIPPED reason=no_api_change sha=$target from=$installed"
  exit 0
fi

if [[ ! -f "$approved_dir/$target" ]]; then
  state_write target_sha="$target" result=not_approved
  log "AUTODEPLOY=SKIPPED reason=not_approved sha=$target from=$installed"
  exit 0
fi

log "AUTODEPLOY=STEP checkout sha=$target from=$installed"
git -C "$repo" checkout --quiet --force --detach "$target" || { log 'AUTODEPLOY=FAIL stage=checkout'; exit 1; }

# .env stays out of the backup: deployments never change it.
backup=$backup_dir/global-classroom-api-$(date -u +%Y%m%dT%H%M%SZ)-$installed.tar.gz
(umask 077; tar -czf "$backup" -C "$app" --exclude=./.env .) || { log 'AUTODEPLOY=FAIL stage=backup'; exit 1; }
mapfile -t old_backups < <(ls -1t "$backup_dir"/global-classroom-api-*.tar.gz | tail -n +$((keep_backups + 1)))
if (( ${#old_backups[@]} )); then rm -f -- "${old_backups[@]}"; fi

restarts() { "$systemctl_bin" show -p NRestarts --value "$unit" 2>/dev/null | tr -d '[:space:]' || true; }
http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$base_url$1" 2>/dev/null || true; }

# Prints the failed stage, or nothing when the service is healthy.
verify() {
  local i code='' started
  started=$(date +%s)
  for ((i = 1; i <= retries; i++)); do
    code=$(http_code /healthz)
    [[ "$code" == 200 ]] && break
    sleep "$retry_sleep"
  done
  [[ "$code" == 200 ]] || { echo "health_${code:-none}"; return; }
  code=$(http_code /api/transcribe-accounts)
  [[ "$code" == 403 ]] || { echo "unsigned_request_${code:-none}"; return; }
  sleep "$observe_seconds"
  "$systemctl_bin" is-active --quiet "$unit" || { echo service_not_active; return; }
  # A restart by hand resets the counter to 0, so any other value is a crash.
  [[ "$(restarts)" =~ ^0?$ ]] || { echo service_restarted; return; }
  [[ "$(journalctl -u "$unit" --since "@$started" -p err --no-pager -q 2>/dev/null | grep -c . || true)" == 0 ]] \
    || echo error_logs
}

rollback() {
  log "AUTODEPLOY=ROLLBACK stage=$1 backup=$(basename "$backup")"
  find "$app" -mindepth 1 -maxdepth 1 ! -name .env -exec rm -rf -- {} +
  tar -xzf "$backup" -C "$app" || { log 'AUTODEPLOY=FAIL stage=rollback_extract'; exit 1; }
  install -m 0644 "$app/$unit" "$unit_dir/$unit"
  "$systemctl_bin" daemon-reload
  "$systemctl_bin" restart "$unit" || true
  state_write target_sha="$target" rolled_back_sha="$target" result=rolled_back failed_stage="$1"
  sleep "$retry_sleep"
  log "AUTODEPLOY=ROLLED_BACK sha=$target to=$installed health=$(http_code /healthz)"
  # Reported as a failed unit so it is noticed. The timer keeps running.
  exit 1
}

log 'AUTODEPLOY=STEP install'
if ! GC_DEPLOY_LOCK_HELD=1 bash "$install_sh" --apply --source-root "$repo"; then rollback install_failed; fi
log 'AUTODEPLOY=STEP restart'
"$systemctl_bin" reset-failed "$unit" 2>/dev/null || true
"$systemctl_bin" restart "$unit" || rollback restart_failed
failed=$(verify)
if [[ -n "$failed" ]]; then rollback "$failed"; fi

state_write installed_sha="$target" target_sha="$target" rolled_back_sha= result=installed failed_stage=
log "AUTODEPLOY=INSTALLED sha=$target from=$installed"
