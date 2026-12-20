#!/bin/bash
# Run symbol × coordination paper sweeps, two at a time. Skips finished files.
set -u
export PATH="/tmp/node24/bin:$PATH"
cd /tmp/CTS-C
JOB=${1:-pause}
STAGE=${2:-base}
GRID=${3:-pause}
BARS=${4:-14400}
DIR=/tmp/CTS-C/.data/reports/pause-sweep/$JOB
mkdir -p "$DIR"
SYMS=$(node -e 'const j=require("/tmp/CTS-C/.data/reports/pause-sweep/symbols.json"); process.stdout.write(j.symbols.join(" "))')
COORDS=${COORDS:-"normal axis block dca relate"}
hold=()
if [ -n "${HOLD:-}" ]; then hold=(--hold "$HOLD"); fi
running=0
max=${MAX_JOBS:-2}
fail=0
for sym in $SYMS; do
  for coord in $COORDS; do
    out="$DIR/${sym}-${coord}.json"
    if [ -f "$out" ]; then
      complete=$(node -e 'const r=require(process.argv[1]); process.stdout.write(r.complete?"yes":"no")' "$out")
      if [ "$complete" = "yes" ]; then echo "SKIP $sym $coord"; continue; fi
    fi
    echo "START $sym $coord $(date -Is)"
    node --max-old-space-size=2200 --import tsx scripts/pause-stage-sweep.mjs \
      --job "$JOB" --stage "$STAGE" --grid "$GRID" --bars "$BARS" \
      --symbol "$sym" --coordination "$coord" --max-heap-mb 1800 "${hold[@]}" \
      > "$DIR/${sym}-${coord}.log" 2>&1 &
    running=$((running+1))
    if [ "$running" -ge "$max" ]; then
      wait -n || fail=1
      running=$((running-1))
    fi
  done
done
wait || fail=1
node --import tsx scripts/pause-stage-sweep.mjs --merge --job "$JOB"
echo "QUEUE_DONE fail=$fail"
exit $fail
