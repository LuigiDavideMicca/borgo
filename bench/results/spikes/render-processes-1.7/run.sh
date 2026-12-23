#!/bin/bash
# inside a container: the example app at 1, 2 and 4 render processes
cd /w && git clone -q -b release/1.7 /in/repo.bundle borgo && cd borgo && bun install --frozen-lockfile >/dev/null 2>&1
mkdir /tmp/load && cp /meas/_load/main.go /tmp/load/ && (cd /tmp/load && go mod init load >/dev/null 2>&1 && go build -o /usr/local/bin/load .)
cd examples/tasks && export NODE_ENV=production BUN_CONFIG_MAX_HTTP_REQUESTS=16384 PORT=3000 API_PORT=3501; bun ../../packages/borgo/src/cli.ts build >/tmp/b.log 2>&1 || { tail /tmp/b.log; exit 1; }
for round in 1 2; do for n in 1 2 4; do
  DB_PATH=/tmp/m$round$n.db BORGO_RENDER_PROCESSES=$n bun ../../packages/borgo/src/cli.ts start >/tmp/s.log 2>&1 & pid=$!
  for i in $(seq 100); do curl -fs localhost:3000/readyz >/dev/null && break; sleep 0.1; done
  for p in / /hydration; do load 1 32 http://127.0.0.1:3000$p >/dev/null; echo "n=$n $p $(load 5 32 http://127.0.0.1:3000$p)"; done
  [ $round = 1 ] && ps -eo rss,args | grep -E "render-process|cli.ts start|dist/api" | grep -v grep | awk '{print "   rss " int($1/1024) " MB " $3 " " $4}'
  kill $pid; wait $pid 2>/dev/null
done; done
