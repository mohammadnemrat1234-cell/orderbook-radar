#!/usr/bin/env bash
# Pull the latest bot from GitHub and restart ONLY the harmonic bot service (nothing else is touched).
set -euo pipefail
APP_DIR="${APP_DIR:-$HOME/zps_harmonic_bot}"
SRC="$(cd "$(dirname "$0")" && pwd)"
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
git -C "$SRC/.." pull --ff-only
cp "$SRC/harmonic_telegram_bot.py" "$APP_DIR/"
$SUDO systemctl restart zps-harmonic-bot
echo "Updated and restarted zps-harmonic-bot.  Log: journalctl -u zps-harmonic-bot -f"
