#!/usr/bin/env bash
# =====================================================================
#  ZPS Order-book Radar — safe installer (isolated)
#  - Everything lives inside THIS folder (venv, data, logs, cloudflared copy).
#  - Own services only: zps-obradar (recorder+site) and zps-obradar-tunnel.
#  - Never stops/edits any other service, port, firewall or web server.
#  - Limits: recorder MemoryMax=150M CPUQuota=30% ; tunnel MemoryMax=100M CPUQuota=15%.
#  Optional env when running:  TG_TOKEN=... TG_CHAT=... COINGLASS_URL=... PORTAL_USER=... PORTAL_PASS=...
# =====================================================================
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="zps-obradar"
cd "$DIR"
say(){ echo "▶ $*"; }
die(){ echo "❌ $*"; exit 1; }

# ---------- 1) Python virtualenv (never touches system packages)
PY="$(command -v python3 || true)"; [ -n "$PY" ] || die "python3 مش موجود"
"$PY" -c 'import sys; sys.exit(0 if sys.version_info>=(3,8) else 1)' || die "لازم Python 3.8 أو أحدث"
if [ ! -x .venv/bin/python ]; then
  say "إنشاء بيئة بايثون خاصة (.venv)"
  if ! "$PY" -m venv .venv >/dev/null 2>&1; then
    rm -rf "$DIR/.venv"
    die "أداة venv مش مركّبة. ركّبها بأمر:  apt-get install -y python3-venv   (آمن وما بيغيّر بوتات غيرك) وبعدين شغّل التركيب من جديد"
  fi
fi
.venv/bin/pip install -q --upgrade pip >/dev/null 2>&1 || true
.venv/bin/pip install -q -r requirements.txt
mkdir -p data bin

# ---------- 2) settings file .env (private, chmod 600, never in git)
port_used(){ (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }   # something already listens there -> used
detect_cg(){
  # find the user's CoinGlass dashboard locally (read-only GET of /api/status)
  local ports p
  ports=$( (ps -eo args 2>/dev/null | grep -i cloudflared | grep -oE '(localhost|127\.0\.0\.1|0\.0\.0\.0):[0-9]+' | grep -oE '[0-9]+$';
             (ss -ltnH 2>/dev/null || netstat -ltn 2>/dev/null) | awk '{print $4}' | grep -oE '[0-9]+$';
             echo 5000 8000 8080 8050 8501 5001) | awk '!s[$0]++')
  for p in $ports; do
    [ -n "${MYPORT:-}" ] && [ "$p" = "$MYPORT" ] && continue
    if curl -s -m 4 "http://127.0.0.1:$p/api/status" 2>/dev/null | grep -q '"shadow"'; then echo "http://127.0.0.1:$p"; return; fi
  done
}
if [ ! -f .env ]; then
  PORT=""
  for p in $(seq 8765 8799); do if ! port_used "$p"; then PORT=$p; break; fi; done
  [ -n "$PORT" ] || die "ما في منفذ فاضي بين 8765 و 8799"
  MYPORT=$PORT
  CG="${COINGLASS_URL:-$(detect_cg || true)}"
  ADMIN="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  cat > .env <<EOF
PORT=$PORT
HOST=127.0.0.1
MAX_WATCH=${MAX_WATCH:-30}
TG_TOKEN=${TG_TOKEN:-}
TG_CHAT=${TG_CHAT:-}
COINGLASS_URL=$CG
CG_LOG_MIN=${CG_LOG_MIN:-0}
ADMIN_TOKEN=$ADMIN
PORTAL_USER=${PORTAL_USER:-}
PORTAL_PASS=${PORTAL_PASS:-}
EOF
  chmod 600 .env
  say "ملف الإعدادات انعمل (.env) — المنفذ $PORT"
else
  # re-run: update only the values passed now
  for k in TG_TOKEN TG_CHAT COINGLASS_URL CG_LOG_MIN MAX_WATCH PORTAL_USER PORTAL_PASS; do
    v="${!k:-}"
    if [ -n "$v" ]; then
      if grep -q "^$k=" .env; then sed -i "s|^$k=.*|$k=$v|" .env; else echo "$k=$v" >> .env; fi
    fi
  done
  if ! grep -q '^COINGLASS_URL=http' .env; then
    MYPORT=$(grep '^PORT=' .env | cut -d= -f2); CG="$(detect_cg || true)"
    [ -n "$CG" ] && sed -i "s|^COINGLASS_URL=.*|COINGLASS_URL=$CG|" .env
  fi
fi
PORT=$(grep '^PORT=' .env | cut -d= -f2)

# ---------- 3) cloudflared (use existing binary read-only, or a private copy in ./bin)
CF="$(command -v cloudflared || true)"
if [ -z "$CF" ]; then
  case "$(uname -m)" in aarch64|arm64) A=arm64;; armv7l) A=arm;; *) A=amd64;; esac
  say "تنزيل نسخة خاصة من cloudflared داخل المجلد"
  curl -fsSL -o bin/cloudflared "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$A" && chmod +x bin/cloudflared
  CF="$DIR/bin/cloudflared"
fi
printf "no-autoupdate: true\n" > bin/cf-own.yml   # own minimal config so the quick tunnel never reads anyone else's cloudflared config
cat > bin/tunnel.sh <<EOF
#!/usr/bin/env bash
# quick tunnel for THIS site only; writes the public link to data/url.txt
"$CF" tunnel --no-autoupdate --config "$DIR/bin/cf-own.yml" --url "http://127.0.0.1:$PORT" 2>&1 | while IFS= read -r line; do
  echo "\$line"
  u=\$(echo "\$line" | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | grep -v '^https://api\.' | head -1)
  [ -n "\$u" ] && echo "\$u" > "$DIR/data/url.txt"
done
EOF
chmod +x bin/tunnel.sh

# ---------- 4) services (own names only)
if [ "$(id -u)" = "0" ] && command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  cat > /etc/systemd/system/$NAME.service <<EOF
[Unit]
Description=ZPS order-book radar + unified site (Mohammad) - isolated
After=network-online.target
[Service]
WorkingDirectory=$DIR
ExecStart=$DIR/.venv/bin/python -I $DIR/radar/recorder.py
Restart=always
RestartSec=10
MemoryHigh=120M
MemoryMax=150M
CPUQuota=30%
Nice=10
[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/systemd/system/$NAME-tunnel.service <<EOF
[Unit]
Description=ZPS radar public link (cloudflared quick tunnel) - isolated
After=network-online.target $NAME.service
[Service]
WorkingDirectory=$DIR
Environment=HOME=$DIR/bin
ExecStart=$DIR/bin/tunnel.sh
Restart=always
RestartSec=15
MemoryMax=100M
CPUQuota=15%
Nice=10
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now $NAME.service >/dev/null 2>&1
  systemctl restart $NAME.service
  systemctl enable $NAME-tunnel.service >/dev/null 2>&1
  rm -f data/url.txt; systemctl restart $NAME-tunnel.service
  MODE=systemd
else
  say "بدون صلاحية root: تشغيل بالخلفية داخل المجلد"
  [ -f data/recorder.pid ] && kill "$(cat data/recorder.pid)" 2>/dev/null || true
  nohup .venv/bin/python -I radar/recorder.py >> data/recorder.log 2>&1 & echo $! > data/recorder.pid
  if [ -f data/tunnel.pid ]; then pkill -P "$(cat data/tunnel.pid)" 2>/dev/null || true; kill "$(cat data/tunnel.pid)" 2>/dev/null || true; fi
  rm -f data/url.txt; nohup bin/tunnel.sh >> data/tunnel.log 2>&1 & echo $! > data/tunnel.pid
  MODE=nohup
fi

# ---------- 5) report
say "انتظار التشغيل…"
for i in $(seq 1 30); do curl -s -m 3 "http://127.0.0.1:$PORT/r/api/health" >/dev/null 2>&1 && break; sleep 2; done
URL=""; for i in $(seq 1 45); do [ -s data/url.txt ] && URL=$(cat data/url.txt) && break; sleep 2; done
echo "=================================================="
echo "✅ التركيب خلص ($MODE)"
echo "الصحة: $(curl -s -m 5 "http://127.0.0.1:$PORT/r/api/health" || echo 'لسا ما ردّ')"
echo "🔗 الرابط: ${URL:-لسا ما طلع — شغّل status.sh بعد دقيقة}/radar"
grep -q '^COINGLASS_URL=http' .env && echo "🎯 مركز CoinGlass مربوط: $(grep '^COINGLASS_URL=' .env | cut -d= -f2)" || echo "🎯 مركز CoinGlass مش مربوط تلقائيًا"
echo "🔑 مفتاح التحكم (للتحديث عن بعد): $(grep '^ADMIN_TOKEN=' .env | cut -d= -f2)"
echo "=================================================="
