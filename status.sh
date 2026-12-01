#!/usr/bin/env bash
# Show status of THIS radar only.
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; cd "$DIR"; NAME=zps-obradar
PORT=$(grep '^PORT=' .env 2>/dev/null | cut -d= -f2)
if command -v systemctl >/dev/null && [ -f /etc/systemd/system/$NAME.service ]; then
  for s in $NAME $NAME-tunnel; do
    echo "$s: $(systemctl is-active $s) · ذاكرة $(( $(systemctl show -p MemoryCurrent --value $s 2>/dev/null || echo 0) / 1048576 ))MB"
  done
else
  for f in recorder tunnel; do p=$(cat data/$f.pid 2>/dev/null); kill -0 "$p" 2>/dev/null && echo "$f: شغال (pid $p)" || echo "$f: متوقف"; done
fi
echo "الصحة: $(curl -s -m 5 "http://127.0.0.1:$PORT/r/api/health" || echo 'ما ردّ')"
echo "🔗 الرابط: $(cat data/url.txt 2>/dev/null || echo 'لسا ما طلع')/radar"
