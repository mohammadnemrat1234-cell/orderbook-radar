#!/usr/bin/env bash
# Stop and remove ONLY this radar's two services. Data and folder are kept (delete the folder yourself if you want).
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; cd "$DIR"; NAME=zps-obradar
if command -v systemctl >/dev/null && [ -f /etc/systemd/system/$NAME.service ]; then
  systemctl disable --now $NAME-tunnel $NAME 2>/dev/null
  rm -f /etc/systemd/system/$NAME.service /etc/systemd/system/$NAME-tunnel.service; systemctl daemon-reload
else for f in recorder tunnel; do kill "$(cat data/$f.pid 2>/dev/null)" 2>/dev/null; done; fi
echo "✅ اتوقفت خدمات الرادار بس. البيانات محفوظة بمجلد data/"
