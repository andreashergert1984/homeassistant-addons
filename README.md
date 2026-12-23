# Andis Home Assistant Add-ons

Add-ons for Home Assistant OS and Supervised installations.

[![Add repository to Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fandreashergert1984%2Fhomeassistant-addons)

Or manually: **Settings → Add-ons → Add-on Store → ⋮ → Repositories**, add
`https://github.com/andreashergert1984/homeassistant-addons`.

## Add-ons

| Add-on | What it does | Architectures | Version | Status (2026-12-23) |
| --- | --- | --- | --- | --- |
| [Hausmeister](hausmeister-ha-addon/README.md) | Smart home tickets that Claude Code drafts and, after your approval, implements: with backups, watches and one-click rollback of the changed files. English and German UI. | amd64, aarch64 | 0.9.1 | maintained, Debian trixie |
| [Yuvomi Family Planner](yuvomi-ha-addon/README.md) | Self-hosted family planner (tasks, calendar, budget, meals, shopping) plus a pantry scan terminal. | amd64, aarch64 | 2.98.0.1 | maintained, upstream image 2.98.0 |
| [Garage S3 Object Storage](garage-ha-addon/) | Lightweight S3-compatible object storage (Garage) with a web UI for buckets and keys. | amd64, aarch64 | 1.4.3 | Debian bookworm, Garage 2.6.0 |
| [MinIO Object Storage](minio-ha-addon/) | S3-compatible object storage server. | amd64, aarch64, armv7 | 1.0.0 | broken: MinIO withdrew its images, use Garage |
| [GitLab CE](gitlab-ce/) | Self-hosted GitLab Community Edition. | amd64 | | not maintained |
| [GitLab Runner](gitlab-runner-ha-addon/) | GitLab Runner for the Home Assistant Supervisor. | amd64, aarch64, armv7 | 1.0.2 | Debian trixie |
| [Jitsi Meet](jitsi-meet-ha-addon/) | Self-hosted video conferencing (Prosody, Jicofo, JVB, Web). | amd64, aarch64 | 2.0.0 | Debian bookworm, unchanged |
| [Odoo 18](odoo-ha-addon/) | Odoo with an embedded PostgreSQL, data in the add-on volume. | amd64 | 1.3 | Python 3.12, PostgreSQL 17 |
| [Echo Server](echo-server-ha-addon/) | Replies with the request data and headers, for debugging proxies and ingress. | amd64, aarch64, armv7 | 1.0.1 | Python 3.13 |

## Hausmeister

![Hausmeister board](https://raw.githubusercontent.com/andreashergert1984/homeassistant-addons/main/hausmeister-ha-addon/images/en/board.png)

Collect wishes and problems on a todo list, by voice or from automations. Claude Code, logged in inside the
add-on, writes a read-only draft as an unprivileged user; you approve it, and it is implemented with a snapshot
before, watches after and a rollback button. The implementation runs as root with a full shell, so read drafts
before you approve them; details and remaining risks in
[Security, honestly](hausmeister-ha-addon/README.md#security-honestly). [More](hausmeister-ha-addon/README.md)
([Deutsch](hausmeister-ha-addon/README.de.md))
