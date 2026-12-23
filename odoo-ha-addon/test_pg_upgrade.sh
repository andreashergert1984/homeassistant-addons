#!/usr/bin/env bash
# Regression test: a PostgreSQL 13 data directory survives the upgrade to 17.
# Usage: ./test_pg_upgrade.sh <image>
set -euo pipefail

docker run --rm --entrypoint bash "${1:?image}" -c '
set -e
mkdir -p /data/postgres && chown odoo:odoo /data/postgres
B=/usr/lib/postgresql/13/bin
su - odoo -c "$B/initdb -D /data/postgres --username=odoo --auth=trust" >/dev/null
su - odoo -c "$B/pg_ctl -D /data/postgres -w -l /tmp/old.log start" >/dev/null
psql -h 127.0.0.1 -U odoo -d template1 -c "create database shop" >/dev/null
psql -h 127.0.0.1 -U odoo -d shop -c "create table t as select 42 as n" >/dev/null
# immediate stop simulates a killed container
su - odoo -c "$B/pg_ctl -D /data/postgres -w -m immediate stop" >/dev/null

/usr/local/bin/start_postgres.sh >/tmp/new.log 2>&1 &
for _ in $(seq 60); do pg_isready -q -h 127.0.0.1 && break; sleep 1; done
test "$(cat /data/postgres/PG_VERSION)" = 17 || { cat /tmp/new.log; exit 1; }
test "$(psql -h 127.0.0.1 -U odoo -d shop -Atc "select n from t")" = 42
test -f /data/postgres.pg13/PG_VERSION
echo "OK: upgrade 13 -> 17"
'
