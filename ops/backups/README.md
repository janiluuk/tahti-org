# Host backups (vimage, vimage6)

What runs where, nightly, and how to get data back. Tahti's own Postgres
and MinIO backups are `scripts/backup.sh` (unchanged).

| Time (host local) | Host           | Job                                                 | Writes                                                                                                                                                                                                                                                                           |
| ----------------- | -------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 03:00             | vimage (root)  | `scripts/backup.sh all`                             | Postgres dumps + MinIO mirror on `/share/disk2`, pushed to vimage6 `~/tahti-backups/tahti/`                                                                                                                                                                                      |
| 04:00             | vimage (root)  | `backup-other-services.sh all` → `/usr/local/sbin/` | giggi + sparkki dumps and uploads, pushed to vimage6 `~/tahti-backups/{giggi,sparkki}/`                                                                                                                                                                                          |
| 04:30             | vimage6 (jani) | `backup-vimage6.sh` → `~/backups/`                  | restic repo `~/backups/restic`: mail, Gitea, Grafana, MariaDB dump, monitoring configs, Docker volumes, `/etc`                                                                                                                                                                   |
| 05:15             | vimage (root)  | `backup-vimage-config.sh` → `/usr/local/sbin/`      | restic repo `/share/disk2/backups/vimage-config-restic`: `/srv` configs and `stack.env` files, `/etc`, `/usr/local`, `/root`, cron; pushed to vimage6 `~/tahti-backups/vimage-config-restic/`                                                                                    |
| 06:00             | vimage (root)  | `pull-vimage6-backup.sh` → `/usr/local/sbin/`       | copy of vimage6's repo at `/share/disk1/backups/vimage6-restic`                                                                                                                                                                                                                  |
| 05:00             | pi4 (jani)     | `stage-pi4-backup.sh` → `~/bin/`                    | `~/backup-staging`: MariaDB dumps, app configs (NPM + certs, Home Assistant, Ghost, Pi-hole, …), `/opt`, `/etc`                                                                                                                                                                  |
| 06:30             | vimage (root)  | `backup-extra-copies.sh` → `/usr/local/sbin/`       | pulls pi4's staging (`rrsync -ro` key) → restic `/share/disk1/backups/pi4-restic`; Tahti dumps + media mirror → restic `/share/disk1/backups/tahti-data-restic`; copies every restic repo to web.local's SSD (`/mnt/ssd/backups`, key `rrsync -wo`, mirrored with `--delete`) and pi4's to vimage6 |

- Off-host pushes to vimage6 use `/root/.ssh/vimage6_backup_ed25519`, which
  vimage6 limits to `rrsync -wo ~/tahti-backups`: remote paths are relative to
  that folder. Test from a shell **without** a forwarded ssh agent
  (`unset SSH_AUTH_SOCK`), as cron runs, or another key is offered first.
- The pull uses `/root/.ssh/vimage6_pull_ed25519`, limited on vimage6 to
  `rrsync -ro ~/backups/restic`.
- restic runs from small Docker images (`vimage-backup`, `vimage6-backup`:
  `alpine` + `restic` + `sqlite`).
- Every job writes `tahti_ops_backup_last_success_timestamp_seconds{service}`
  to vimage's node-exporter textfile directory; `TahtiServiceBackupStale` /
  `Critical` / `TahtiBackupPullFailed` in
  `ops/monitoring/vimage6/prometheus-tahti-alerts.yml` alert on it, delivered
  to ops@tahti.live by Alertmanager on vimage6.

## Passwords

Each restic password is kept on both hosts and must also be in the password
manager:

- vimage6 repo: vimage6 `~/backups/restic.pass`, vimage `/root/.config/restic/vimage6.pass`
- vimage config repo: vimage `/root/.config/restic/vimage-config.pass`, vimage6 `~/backups/vimage-config.pass`
- pi4 and tahti-data repos: vimage `/root/.config/restic/{pi4,tahti-data}.pass`, vimage6 `~/backups/{pi4,tahti-data}.pass`

web.local's copy is a mirror (`--delete`), so packs that restic prunes on
vimage disappear there too. The trade-off (user decision 2026-12-15): a
compromised vimage could also empty that copy.

## Restore

```sh
R="docker run --rm -e RESTIC_PASSWORD_FILE=/pass -e RESTIC_REPOSITORY=/repo \
  -v <pass file>:/pass:ro -v <repo>:/repo -v /tmp/restore:/out vimage-backup restic"
$R snapshots
$R restore latest --target /out --include /src/infra/mail/mail-data
$R dump latest /src/srv/tahti/infra/stack.env > stack.env
```

Databases come back from the dumps in `/src/staging/` (MariaDB
`mariadb-all.sql.gz`, Gitea and Grafana SQLite copies).

## Not covered yet

- Offsite: every copy is in the house (vimage, vimage6, web.local).
- vimage7 and the hosts listed in tahti-player `docs/todo/backup-audit-all-hosts.md`.
