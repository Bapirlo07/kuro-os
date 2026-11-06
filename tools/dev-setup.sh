#!/usr/bin/env bash
# Install the lint tools tools/check uses into a private folder (no sudo, no pacman, nothing system-wide).
#   bash tools/dev-setup.sh
set -euo pipefail
D=${BAPIRLO_DEV:-$HOME/.local/share/bapirlo-dev}
mkdir -p "$D"
python3 -m venv "$D/venv"
"$D/venv/bin/pip" -q install ruff shellcheck-py
cd "$D"
[[ -f package.json ]] || npm init -y >/dev/null
npm i --silent --no-fund --no-audit eslint@9 globals@15
"$D/venv/bin/ruff" --version
"$D/venv/bin/shellcheck" --version | sed -n 2p
"$D/node_modules/.bin/eslint" --version
