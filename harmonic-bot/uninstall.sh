#!/usr/bin/env bash
# Stop and remove ONLY the harmonic bot service. Its data folder is kept (candles + sent-signal state).
set -euo pipefail
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
$SUDO systemctl disable --now zps-harmonic-bot || true
$SUDO rm -f /etc/systemd/system/zps-harmonic-bot.service
$SUDO systemctl daemon-reload
echo "zps-harmonic-bot removed. Data kept in ~/zps_harmonic_bot/data"
