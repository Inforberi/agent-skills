#!/usr/bin/env bash
# Real upstream Skills CLI; Linux, Git, Bash, Node >=22.20, npm, Python 3.
# Usage: bash scripts/verify-install-offline.sh /path/to/prewarmed/npm-cache
# Prewarm separately if authorized, e.g. npm install --prefix DIR --cache CACHE --ignore-scripts skills@1.7.4
# Tests the current *committed* tree. No API credentials, host applications, or model calls.
set -euo pipefail
repo=$(git rev-parse --show-toplevel)
[[ -z $(git -C "$repo" status --porcelain --untracked-files=no) ]] || { echo 'Commit the candidate before testing.' >&2; exit 1; }
rev=$(git -C "$repo" rev-parse HEAD)
old=$(git -C "$repo" rev-parse "${PREVIOUS_REVISION:-0ade939}^{commit}")
[[ $old != "$rev" ]] || { echo 'Choose a different PREVIOUS_REVISION for the update probe.' >&2; exit 1; }
cache=$(cd "${1:?supply offline npm cache}" && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/home"
cp -R "$cache" "$tmp/cache"
unset GITHUB_TOKEN GH_TOKEN NPM_TOKEN NODE_AUTH_TOKEN SSH_AUTH_SOCK
export HOME="$tmp/home" CI=1 DO_NOT_TRACK=1 DISABLE_TELEMETRY=1 GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file
export npm_config_cache="$tmp/cache" npm_config_offline=true npm_config_ignore_scripts=true npm_config_fund=false npm_config_audit=false
export SKILLS_DOWNLOAD_URL=http://127.0.0.1:9 SKILLS_API_URL=http://127.0.0.1:9 SKILLS_CLONE_TIMEOUT_MS=5000
export HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 ALL_PROXY=http://127.0.0.1:9
git config --global "url.file://$repo.insteadOf" https://github.com/Inforberi/agent-skills.git
s="$repo/skills/setup-agent-skills"
run() { node "$s/scripts/skill-lock.mjs" "$@"; }
deny() { if "$@"; then echo "Unexpected success: $*" >&2; exit 1; fi; }
for client in codex claude-code gemini-cli cursor github-copilot antigravity opencode; do
  mkdir "$tmp/$client"; cd "$tmp/$client"
  run init
  run install --agent "$client" --revision "$old" go-backend >/dev/null
  run doctor --agent "$client" --revision "$old" --expect go-backend >/dev/null
  deny run doctor --agent "$client" --revision "$rev" go-backend >/dev/null
  run update --agent "$client" --revision "$rev" go-backend >/dev/null
  run doctor --agent "$client" --revision "$rev" go-backend >/dev/null
  dir=$(node -p "require(process.argv[1]).clients.find(c=>c.id===process.argv[2]).skillsDir" "$s/assets/clients.json" "$client")
  [[ -f $dir/go-backend/SKILL.md ]]
  if [[ $dir == .agents/skills ]]; then
    deny run remove --agent "$client" --revision "$rev" go-backend >/dev/null 2>&1
    [[ -f $dir/go-backend/SKILL.md ]]
  fi
  run remove --shared --agent "$client" --revision "$rev" go-backend >/dev/null
  [[ ! -e $dir/go-backend && ! -L $dir/go-backend ]]
  deny run doctor --agent "$client" --revision "$rev" go-backend >/dev/null
  echo "PASS: $client install, old ref, update, verified new ref, scoped/shared removal"
done
mkdir "$tmp/generic"; cd "$tmp/generic"; run init
run plan --agent generic go-backend | grep -q '"manual"'
deny run install --agent generic --revision "$rev" go-backend >/dev/null 2>&1
[[ ! -e .agents ]]
echo 'PASS: generic manual only'
mkdir "$tmp/selective"; cd "$tmp/selective"; run init
run install --agent codex --revision "$rev" build-from-design >/dev/null
run doctor --agent codex --revision "$rev" build-from-design >/dev/null
[[ -f .agents/skills/product-ui/references/visual-verification.md && -f .agents/skills/setup-agent-skills/references/mockup-review.md && ! -e .agents/skills/unslop ]]
deny run remove --shared --agent codex --revision "$rev" product-ui >/dev/null 2>&1
echo 'PASS: selective sibling files, optional external absent, required sibling preserved'
mkdir "$tmp/migrate"; cd "$tmp/migrate"
git -C "$repo" show fdc3652:skills/setup-agent-skills/assets/skills.lock > skills.lock
run init; run plan build-from-design > old.json
(cd "$tmp/selective"; run plan build-from-design) > fresh.json
cmp old.json fresh.json
echo "PASS: historical lock produces same dependency plan as fresh lock at $rev"
