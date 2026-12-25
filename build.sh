#!/bin/bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"

echo "Building Zagreb Plotter (Tauri desktop app)..."
echo ""

GREEN='\033[0;32m'
BLUE='\033[0;34m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${BLUE}Checking prerequisites...${NC}"

if ! command -v node &> /dev/null; then
    echo -e "${RED}Error: Node.js is not installed.${NC}" >&2
    exit 1
fi

if ! command -v npm &> /dev/null; then
    echo -e "${RED}Error: npm is not installed.${NC}" >&2
    exit 1
fi

if ! command -v cargo &> /dev/null; then
    echo -e "${RED}Error: Rust/Cargo is not installed. Install via https://rustup.rs${NC}" >&2
    exit 1
fi

echo -e "${GREEN}All prerequisites met.${NC}"
echo ""

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/frontend"

echo -e "${BLUE}Installing frontend dependencies...${NC}"
npm install
echo -e "${GREEN}Dependencies installed.${NC}"
echo ""

echo -e "${BLUE}Building Tauri application...${NC}"
npm run tauri:build
echo -e "${GREEN}Build complete!${NC}"
echo ""
echo "App bundle output:"
echo "  frontend/src-tauri/target/release/bundle/macos/Zagreb Plotter.app"
