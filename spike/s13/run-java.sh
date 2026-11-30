#!/bin/bash
# usage: run-java.sh <jar> <db> <port>
source /opt/loom-tc/env.sh
export SPRING_DATASOURCE_URL="jdbc:postgresql://localhost:5432/$2" SPRING_DATASOURCE_USERNAME=postgres SPRING_DATASOURCE_PASSWORD=pg
export TEST_RESET=1 TEST_RESET_TOKEN=t SERVER_PORT=$3
nohup java -jar "$1" > /tmp/java-$3.log 2>&1 &
echo $! > /tmp/java-$3.pid
for i in $(seq 1 90); do curl -sf localhost:$3/health >/dev/null && break; sleep 1; done
curl -s localhost:$3/health; echo
