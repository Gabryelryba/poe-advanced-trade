#!/usr/bin/env bash
# PoE Advanced Trade - starts the app on Linux, macOS or WSL: ./start.sh
set -e
cd "$(dirname "$0")"

# nvm users: load it so "node" is found
[ -s "$HOME/.nvm/nvm.sh" ] && source "$HOME/.nvm/nvm.sh" >/dev/null

if ! command -v node >/dev/null 2>&1; then
  echo
  echo "Node.js is not installed."
  echo "Install the LTS version from https://nodejs.org (or with your package manager) and run ./start.sh again."
  exit 1
fi

if [ ! -f node_modules/electron/package.json ]; then
  echo
  echo "First run: installing the app. This takes a minute or two..."
  npm install --no-audit --no-fund
fi

exec npm start
