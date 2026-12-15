#!/usr/bin/env bash
# PoE Advanced Trade - starts the app on Linux, macOS or WSL: ./start.sh
#
# Uses the installed Node.js if it is 18 or newer. Otherwise downloads a
# private copy of the latest Node.js LTS into .runtime/ (no admin rights, no
# system changes), checked against the official SHA-256 list from nodejs.org.
set -e
cd "$(dirname "$0")"

# nvm users: load it so "node" is found
[ -s "$HOME/.nvm/nvm.sh" ] && source "$HOME/.nvm/nvm.sh" >/dev/null

node_ok() { command -v node >/dev/null 2>&1 && node -e 'process.exit(+process.versions.node.split(".")[0] < 18)'; }

ensure_node() {
  node_ok && return
  local rt=".runtime" os arch dir
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) echo "Unsupported system. Install Node.js LTS from https://nodejs.org"; exit 1 ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) arch=x64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) echo "Unsupported CPU. Install Node.js LTS from https://nodejs.org"; exit 1 ;;
  esac
  dir=$(ls -d "$rt"/node-v*-"$os"-"$arch" 2>/dev/null | sort | tail -n 1 || true)
  if [ -z "$dir" ] || [ ! -x "$dir/bin/node" ]; then
    echo "Node.js was not found: downloading a private copy for this app (first run only, about 50 MB)..."
    local ver file expected actual
    ver=$(curl -fsSL https://nodejs.org/dist/index.tab | awk -F'\t' 'NR > 1 && $10 != "-" { print $1; exit }')
    [ -n "$ver" ] || { echo "Could not reach nodejs.org. Check your internet connection."; exit 1; }
    file="node-$ver-$os-$arch.tar.gz"
    mkdir -p "$rt"
    curl -fsSL "https://nodejs.org/dist/$ver/$file" -o "$rt/$file"
    expected=$(curl -fsSL "https://nodejs.org/dist/$ver/SHASUMS256.txt" | awk -v f="$file" '$2 == f { print $1 }')
    if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$rt/$file" | awk '{ print $1 }')
    else actual=$(shasum -a 256 "$rt/$file" | awk '{ print $1 }'); fi
    if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
      rm -f "$rt/$file"
      echo "The downloaded Node.js did not match the official checksum. Try again later."
      exit 1
    fi
    tar -xzf "$rt/$file" -C "$rt"
    rm -f "$rt/$file"
    dir="$rt/node-$ver-$os-$arch"
    echo "Node.js $ver ready."
  fi
  export PATH="$PWD/$dir/bin:$PATH"
}

ensure_node

if [ ! -f node_modules/electron/package.json ]; then
  echo
  echo "First run: installing the app. This takes a minute or two..."
  npm install --no-audit --no-fund
fi

exec npm start
