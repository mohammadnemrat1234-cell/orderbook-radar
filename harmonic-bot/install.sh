#!/usr/bin/env bash
# Suhaib Harmonic — Telegram signals bot, installed as its OWN isolated service: zps-harmonic-bot
#  * own folder (~/zps_harmonic_bot), own service name, no open ports, touches no other service or file
#  * restarts by itself if it crashes and after a server reboot (systemd Restart=always)
#  * limited resources so it never slows other bots on the server (MemoryMax / CPUQuota / Nice)
# Usage (once):  TG_TOKEN="token_from_BotFather" bash install.sh
# Real trading (optional): also set BINANCE_KEY=... BINANCE_SECRET=... (TRADE_USDT, MAX_OPEN_TRADES, DAILY_MAX_LOSS_USDT)
set -euo pipefail
: "${TG_TOKEN:?Set the bot token first:  TG_TOKEN=\"123:ABC\" bash install.sh}"
TG_CHAT="${TG_CHAT:--1005889053996}"
APP_DIR="${APP_DIR:-$HOME/zps_harmonic_bot}"
SERVICE=zps-harmonic-bot
SRC="$(cd "$(dirname "$0")" && pwd)"
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
PY="$(command -v python3)"
"$PY" -c 'import sys; assert sys.version_info >= (3, 9), "Python 3.9+ needed"'

mkdir -p "$APP_DIR/data"
cp "$SRC/harmonic_telegram_bot.py" "$APP_DIR/"
( umask 077; cat > "$APP_DIR/.env" <<EOF
TG_TOKEN=$TG_TOKEN
TG_CHAT=$TG_CHAT
HSI_DATA_DIR=$APP_DIR/data
BINANCE_KEY=${BINANCE_KEY:-}
BINANCE_SECRET=${BINANCE_SECRET:-}
BINANCE_TESTNET=${BINANCE_TESTNET:-0}
TRADE_USDT=${TRADE_USDT:-50}
MAX_OPEN_TRADES=${MAX_OPEN_TRADES:-3}
DAILY_MAX_LOSS_USDT=${DAILY_MAX_LOSS_USDT:-15}
TRADE_CHAT_ID=${TRADE_CHAT_ID:-}
EOF
)
$SUDO tee /etc/systemd/system/$SERVICE.service >/dev/null <<EOF
[Unit]
Description=Suhaib Harmonic Telegram signals (zps, isolated)
After=network-online.target
Wants=network-online.target

[Service]
User=$(id -un)
WorkingDirectory=$APP_DIR
EnvironmentFile=$APP_DIR/.env
ExecStart=$PY -u $APP_DIR/harmonic_telegram_bot.py
Restart=always
RestartSec=20
MemoryMax=400M
CPUQuota=35%
Nice=10

[Install]
WantedBy=multi-user.target
EOF
$SUDO systemctl daemon-reload
$SUDO systemctl enable --now $SERVICE
sleep 3
$SUDO systemctl --no-pager --lines=15 status $SERVICE || true
echo
echo "Installed as $SERVICE in $APP_DIR"
echo "Live log:   journalctl -u $SERVICE -f"
echo "IMPORTANT: stop the Colab copy, otherwise every signal is sent twice."
