#!/bin/bash
# Runs when a Claude Code session starts (.claude/settings.json, SessionStart hook).
# Brings a clean main up to date with GitHub and reports anything Claude must sort out
# before working, so nobody has to remember git steps. Never fails the session.

cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/..}" 2>/dev/null || exit 0
echo "Session start check (scripts/session-start.sh):"

for tool in git node npm gh uv; do
  command -v "$tool" >/dev/null 2>&1 || echo "- ACTION: '$tool' is not installed (see AGENTS.md, New machine)."
done
command -v gh >/dev/null 2>&1 && ! gh auth status >/dev/null 2>&1 && echo "- ACTION: not logged in to GitHub; run gh auth login."
[ -f local-data/data-dir.txt ] || echo "- Note: no local-data/data-dir.txt, so parity tests on real runs are skipped (see AGENTS.md, New machine)."

branch=$(git branch --show-current 2>/dev/null)
dirty=$(git status --porcelain 2>/dev/null)

if git fetch --quiet origin 2>/dev/null; then
  if [ "$branch" = "main" ] && [ -z "$dirty" ]; then
    behind=$(git rev-list --count main..origin/main 2>/dev/null)
    if [ "${behind:-0}" -gt 0 ]; then
      if git merge --ff-only --quiet origin/main 2>/dev/null; then
        echo "- Updated main with $behind new change(s) from GitHub."
      else
        echo "- ACTION: main and GitHub have diverged; rebase local commits onto origin/main."
      fi
    else
      echo "- main is up to date with GitHub."
    fi
  fi
else
  echo "- ACTION: could not reach GitHub (offline or not logged in: gh auth status)."
fi

[ "$branch" != "main" ] && echo "- ACTION: on branch '$branch', not main. Find out why before working."
[ -n "$dirty" ] && echo "- ACTION: unpublished edits from an earlier session:" && echo "$dirty" | sed 's/^/    /'
ahead=$(git rev-list --count origin/main..HEAD 2>/dev/null)
[ "${ahead:-0}" -gt 0 ] && echo "- ACTION: $ahead commit(s) not pushed yet (an earlier publish did not finish)."

email=$(git config user.email)
case "$email" in
  *@users.noreply.github.com) ;;
  *) echo "- ACTION: git email is '${email:-unset}'; set this repo's user.email to the GitHub noreply address (public history)." ;;
esac

if [ ! -d node_modules ]; then
  echo "- ACTION: dependencies not installed; run npm install."
elif [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "- ACTION: dependencies changed; run npm install."
fi
exit 0
