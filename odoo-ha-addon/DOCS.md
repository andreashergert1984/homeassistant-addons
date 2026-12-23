# Odoo Add-on Documentation

## Workflow

- On first start, the script checks if the PostgreSQL data folder has been initialized (`/data/postgres/PG_VERSION`). If not, it runs `initdb`, starts Postgres, creates the user and DB, then shuts it down.  
- Then, using `supervisord`, it starts PostgreSQL, then Odoo.  
- Odoo is configured (via command ‑line) to connect to Postgres at `127.0.0.1` inside the container.

## Configuration Options Table

| Option               | Default        | Description                                |
|----------------------|------------------|--------------------------------------------|
| db_user              | `odoo`           | PostgreSQL username                       |
| db_password          | `odoo`           | PostgreSQL user password                  |
| db_name              | `odoo`           | Database name for Odoo                    |
| odoo_admin_password  | `admin`          | Master/admin password for Odoo             |
| addons_path          | `/mnt/data/addons` | Where to mount/add custom Odoo modules inside container |

## Accessing Odoo

Open a web browser to:


## Upgrade from add-on version 1.2 or older

Version 1.3 uses PostgreSQL 17. An existing PostgreSQL 13 data directory is upgraded on the first start.
Create a Home Assistant backup before updating. The old data is kept in `/data/postgres.pg13`; delete it
once Odoo works, as it takes up space in the volume and in backups.
