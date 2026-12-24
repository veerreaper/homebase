#!/bin/sh
set -eu
export AGENT_TOKEN=$(node -p "require('crypto').randomBytes(24).toString('hex')")
export HOMEBASE_URL=http://127.0.0.1:8788/ingest
node -e "require('http').createServer((q,r)=>{q.resume();r.end('ok')}).listen(8788,'127.0.0.1')" &
sink=$!
agent/target/release/homebase-agent &
agent=$!
trap 'kill "$agent" "$sink"' EXIT
sleep 31
echo "agent usage $(uname -m) $(rustc -V) $(ps -p "$agent" -o pcpu=,rss=) CPU percent and KiB RSS"

