#!/usr/bin/env bash
# Pull new code for THIS radar and restart only its recorder (the public link stays the same).
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; cd "$DIR"; NAME=zps-obradar
git pull --ff-only
.venv/bin/pip install -q -r requirements.txt
if command -v systemctl >/dev/null && [ -f /etc/systemd/system/$NAME.service ]; then systemctl restart $NAME
else [ -f data/recorder.pid ] && kill "$(cat data/recorder.pid)" 2>/dev/null || true
     nohup .venv/bin/python -I radar/recorder.py >> data/recorder.log 2>&1 & echo $! > data/recorder.pid; fi
sleep 5; bash status.sh
