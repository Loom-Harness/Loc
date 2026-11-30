#!/bin/bash
# usage: run-net.sh <projdir> <db> <port>
source /opt/loom-tc/env.sh
cd "$1"
export ConnectionStrings__Default="Host=localhost;Port=5432;Database=$2;Username=postgres;Password=pg"
export TEST_RESET=1 TEST_RESET_TOKEN=t ASPNETCORE_URLS=http://localhost:$3
export TEST_RESET_TOKEN=t
nohup dotnet run -c Release --no-build > /tmp/net-$3.log 2>&1 &
echo $! > /tmp/net-$3.pid
for i in $(seq 1 60); do curl -sf localhost:$3/health >/dev/null && break; sleep 1; done
curl -s localhost:$3/health; echo
