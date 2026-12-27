#!/usr/bin/env bash
# Check and render <work_dir>/project with HyperFrames, then make a contact sheet to look at.
#   bash render.sh <work_dir>
set -euo pipefail
# Amit asked that HyperFrames usage data never be sent.
export HYPERFRAMES_NO_TELEMETRY=1 DO_NOT_TRACK=1 PUPPETEER_SKIP_DOWNLOAD=1
WORK=$(cd "$1" && pwd)
TOOLS="${LEARN_REEL_TOOLS:-${TMPDIR:-/tmp}/learn-reel-tools}"
mkdir -p "$TOOLS"
if [ ! -x "$TOOLS/node_modules/.bin/hyperframes" ]; then
  (cd "$TOOLS" && npm init -y >/dev/null && npm i --no-fund --no-audit hyperframes@0.10.79 gsap@3 @fontsource/heebo@5 @fontsource/frank-ruhl-libre@5)
fi
HF="$TOOLS/node_modules/.bin/hyperframes"
A="$WORK/project/assets"
cp "$TOOLS/node_modules/gsap/dist/gsap.min.js" "$A/"
for f in heebo frank-ruhl-libre; do for s in hebrew latin; do for w in 400 500 700; do
  cp "$TOOLS/node_modules/@fontsource/$f/files/$f-$s-$w-normal.woff2" "$A/fonts/"
done; done; done
cd "$WORK/project"
"$HF" check --json 2>/dev/null > "$WORK/check.json" || true
python3 - "$WORK/check.json" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
seen = set()
for part in ("lint", "runtime", "layout"):
    for f in r.get(part, {}).get("findings", []):
        line = f"{f['severity']}: {f.get('code','')}: {f.get('message','')}"
        # We post to Instagram and Facebook; the narrower TikTok / Shorts margins do not apply.
        if f.get("code") == "outside_safe_zone" and not any(n in line for n in ("Instagram", "Facebook", "Reels")):
            continue
        if f["severity"] != "info" and line not in seen:
            seen.add(line); print(line)
print("check ok" if r["ok"] else "CHECK FAILED")
sys.exit(0 if r["ok"] else 1)
PY
"$HF" render -o "$WORK/reel.mp4" -q delivery -f 30 --max-bitrate 6M --quiet
D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$WORK/reel.mp4")
ffmpeg -v error -y -i "$WORK/reel.mp4" -vf "fps=24/$D,scale=300:-1,tile=8x3" -frames:v 1 "$WORK/sheet.png"
ffprobe -v error -show_entries stream=codec_name,width,height:format=duration,size -of compact "$WORK/reel.mp4"
sha256sum "$WORK/reel.mp4"
