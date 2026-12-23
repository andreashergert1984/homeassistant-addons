#!/usr/bin/env bash
set -e

POSTGRES_DATA=/data/postgres
POSTGRES_BIN=/usr/lib/postgresql/17/bin/postgres
POSTGRES_INITDB=/usr/lib/postgresql/17/bin/initdb
POSTGRES_USER=odoo
OLD_BIN=/usr/lib/postgresql/13/bin
NEW_BIN=/usr/lib/postgresql/17/bin

# Ensure folder exists and has correct ownership
mkdir -p $POSTGRES_DATA
chown -R odoo:odoo $POSTGRES_DATA

# Upgrade a PostgreSQL 13 data directory (add-on <= 1.2). The old directory is
# kept as $POSTGRES_DATA.pg13; if anything fails, it stays in place untouched.
if [ "$(cat "$POSTGRES_DATA/PG_VERSION" 2>/dev/null)" = "13" ]; then
    echo "Upgrading PostgreSQL data from 13 to 17..."
    NEW_DATA="$POSTGRES_DATA.new"
    rm -rf "$NEW_DATA"
    # Start and stop once: recovers an unclean shutdown and reads encoding and locale
    su - odoo -c "$OLD_BIN/pg_ctl -D $POSTGRES_DATA -w -t 600 -l /tmp/pg13.log -o '-c listen_addresses=' start"
    LOCALE=$(su - odoo -c "$NEW_BIN/psql -U $POSTGRES_USER -d template1 -AtF' ' -c \"select pg_encoding_to_char(encoding), datcollate, datctype from pg_database where datname = 'template0'\"")
    su - odoo -c "$OLD_BIN/pg_ctl -D $POSTGRES_DATA -w -t 600 -m fast stop"
    read -r ENCODING COLLATE CTYPE <<< "$LOCALE"
    mkdir -p "$NEW_DATA"
    chown odoo:odoo "$NEW_DATA"
    su - odoo -c "$POSTGRES_INITDB -D $NEW_DATA --username=$POSTGRES_USER --auth=trust --encoding=$ENCODING --lc-collate=$COLLATE --lc-ctype=$CTYPE"
    su - odoo -c "cd /tmp && $NEW_BIN/pg_upgrade -U $POSTGRES_USER -b $OLD_BIN -B $NEW_BIN -d $POSTGRES_DATA -D $NEW_DATA"
    mv "$POSTGRES_DATA" "$POSTGRES_DATA.pg13"
    mv "$NEW_DATA" "$POSTGRES_DATA"
    echo "Upgrade done. Old data is kept in $POSTGRES_DATA.pg13."
fi

# Initialize database if it doesn't exist
if [ ! -f "$POSTGRES_DATA/PG_VERSION" ]; then
    su - odoo -c "$POSTGRES_INITDB -D $POSTGRES_DATA --username=$POSTGRES_USER --auth=trust"
fi

# Start PostgreSQL as odoo
exec su - odoo -c "$POSTGRES_BIN -D $POSTGRES_DATA"
