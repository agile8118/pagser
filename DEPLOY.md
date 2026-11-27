# Deploying pagser

When Joseph says "deploy" (or "deploy pagser"), follow this file exactly. It ships what is committed
on `master` here to production at https://pagser.com, and migrates the production database. Don't
improvise around it: if a step fails or something looks different from what's described, stop and
report.

## The server, and what you may touch

`ssh sun` logs in as `ubuntu` on the production VPS. **It also runs other apps and sites**
(PM2: `cododev`, `dbvault`, `janitor`, `rustle`, `weer`; nginx: `cododev.conf`, `rustle.conf`,
`weer.conf`; their own databases on the same PostgreSQL). Treat every one of them as off limits.

pagser on the server:

| What | Where |
|---|---|
| Checkout | `~/pagser` (git, branch `master`, pulls from `https://github.com/agile8118/pagser.git`) |
| App | PM2 process **`pagser`**: 2 instances in cluster mode, `packages/server/dist/index.js`, port 3080 |
| Build output | Not in git: `packages/*/dist`, `packages/server/public/scripts`, the CSS. `yarn build` on the server makes them |
| Env vars | AWS SSM `/pagser/prod/`, loaded by `packages/server/env.sh` (there is no `.env` on the server) |
| Web | nginx `conf.d/pagser.conf` proxies pagser.com / www.pagser.com → localhost:3080 (behind Cloudflare) |
| Database | PostgreSQL 18 on localhost:5432, database **`pagser`**, user `postgres` |
| Files | Cloudflare R2 (photos, attachments). Deploys never touch it |
| Logs | `pm2 logs pagser`, and `packages/server/logs/<date>/` |
| Backups | **dbvault** (a separate app, see below) dumps `pagser` to S3 every 2 hours, plus a daily snapshot. Each deploy also takes one dbvault backup and one local dump in `~/pagser-backups/` |

### dbvault, the backup tool

`~/dbvault` (PM2 process `dbvault`, repo `agile8118/dbvault`) backs up the `weer`, `pagser`,
`cododev` and `rustle` databases to the S3 bucket in us-east-2. It is its own app: don't touch its
process, files or `.env`. Its README says every 15 minutes; the code (`app.js`) runs every **120
minutes** (currently at :46 past every other hour), and a **daily** snapshot about every 24 hours,
both counted from when the process last started.

- `backups/<ISO timestamp>/pagser-bak.sql`: every run, deleted after 8 days.
- `daily/<YYYY-MM-DD>/pagser-bak.sql`: locked against deletion for 7 days, deleted after 30.
- The dumps are plain SQL made with `--clean --create`: **restoring one drops the whole `pagser`
  database and recreates it**, after terminating its connections.

From a deploy you may run exactly one dbvault command, which adds a backup and changes nothing else:
`~/dbvault/env.sh node ~/dbvault/app.js backup pagser`. It prints `Backed up pagser@<timestamp>` on
success; on failure it prints `Error backing up pagser` but still exits 0, so check the output.

**The server checkout has one known local change:** `packages/server/ecosystem.config.cjs` sets
`instances: 2` (git has `"max"`). It's intentional; leave it alone. The deploy tolerates exactly that
file being modified and stops on anything else. (If Joseph commits `instances: 2`, drop the exception.)

**Allowed:** inside `~/pagser`: `git` (status, fetch, pull --ff-only, log, diff, and the rollback
below), `yarn install --frozen-lockfile`, `yarn build`, `yarn migrate` (in `packages/server`, after a
backup), `pm2 reload pagser`, `pm2 ls`, `pm2 logs pagser`, `curl` to check the site, `pg_dump` /
read-only queries on the `pagser` database as described below, `dbvault backup pagser` (above), and
listing dbvault's backups.

**Never:**
- `sudo`, anything that edits `/etc` (nginx, system config), installs or upgrades packages, Node,
  PM2 or PostgreSQL, or restarts nginx or PostgreSQL. If a deploy seems to need one of these, stop
  and ask.
- PM2 commands that touch more than `pagser`: `pm2 restart all`, `reload all`, `stop`/`delete` of
  anything, `pm2 kill`, `pm2 update`, `pm2 save`, `pm2 startup`, `pm2 flush` (it clears every app's
  logs). Always name the process: `pagser`. Don't use `yarn start` / `yarn prod` either: they run
  `pm2 start`, which would add a second set of pagser processes.
- `yarn seed`, `yarn setup`, `yarn test`, `yarn test:seed` or Playwright on the server. **Seed drops
  every pagser table** (users, pages, comments, everything), and the test setup creates and wipes
  databases.
- Connecting to any database but `pagser`, `DROP DATABASE`/`TABLE`, `TRUNCATE`, `CREATE/ALTER/DROP
  ROLE`, or changing PostgreSQL settings. The app's user is the `postgres` superuser, so nothing stops
  these but you. Schema changes only happen through `yarn migrate` (see "Database changes").
- Restoring a backup without Joseph's explicit go-ahead: it replaces live data.
- Any dbvault command except `backup pagser`. Above all **never `dbvault restore all@…`**: it drops and
  recreates every app's database (weer, cododev, rustle too). `dbvault backup all`, PM2 commands on
  `dbvault`, and its files are off limits as well.
- Anything outside `~/pagser` (other apps' folders, `~/.ssh`, `~/.aws`, `~/.pm2` config), except
  `~/pagser-backups` and the one dbvault command above. Deleting objects in R2/S3, including the
  dbvault bucket.
- Editing files on the server, `git push` from the server, or `git reset --hard` (it would also wipe
  the `instances: 2` change). All changes go through git from this machine.
- Printing secrets: don't echo `env`, SSM values, `.env` files, `pm2 env`, `pm2 describe` (it prints
  env vars) or `pm2 jlist` unfiltered.

## Deploy

### 1. On this Mac (`/Users/Shared/dev/pagser`)

```sh
git status -sb          # must be on master, with nothing uncommitted
git log --oneline origin/master..master   # what will ship
(cd packages/server && npx tsc --noEmit -p .) && (cd packages/web && npx tsc --noEmit -p .)
git push origin master
```

If there are uncommitted changes, ask whether to commit them first; don't deploy around them.
Commit messages follow the repo's style ("Adds …", "Updates …", "Fixes …"), with no co-author lines.
If the type check fails, stop.

### 2. On the server

Run this as one command. In order, it:
1. Checks the checkout (only the known `ecosystem.config.cjs` change is allowed), and records the
   commit it starts from for rollback.
2. Pulls fast-forward only, and installs only when the lockfile or a package.json changed.
3. Waits if a `pg_dump` is running (dbvault's scheduled backup), then backs up the database twice:
   a local dump (fast to restore, checked to be readable) and an off-site dbvault backup to S3.
4. Runs pending migrations. This comes before the reload because new code may depend on them; old
   code must keep working on the migrated schema (see "Database changes"). If a table is still busy,
   the migration gives up after 10 seconds without applying anything instead of stalling the site.
5. Builds everything and reloads only `pagser`.

```sh
ssh sun bash -s <<'EOF'
deploy() {
set -euo pipefail
cd ~/pagser
DIRTY=$(git status --porcelain | grep -vx ' M packages/server/ecosystem.config.cjs' || true)
[ -z "$DIRTY" ] || { echo "STOP: unexpected local changes on the server:"; echo "$DIRTY"; exit 1; }
[ "$(git rev-parse --abbrev-ref HEAD)" = master ] || { echo "STOP: not on master"; exit 1; }
OLD=$(git rev-parse HEAD)
echo "Deploying from $OLD"
git pull --ff-only origin master
NEW=$(git rev-parse HEAD)
[ "$OLD" != "$NEW" ] || echo "Nothing new to pull; rebuilding and reloading anyway."
git log --oneline "$OLD..$NEW"
if git diff --name-only "$OLD" "$NEW" | grep -qE '(^|/)(package\.json|yarn\.lock)$'; then
  echo "Dependencies changed: installing"
  yarn install --frozen-lockfile
fi

# Don't start while dbvault's scheduled pg_dump is running (it runs every 2 hours)
for i in $(seq 1 24); do pgrep -x pg_dump > /dev/null || break; echo "Waiting for a running pg_dump (dbvault)..."; sleep 5; done
! pgrep -x pg_dump > /dev/null || { echo "STOP: a pg_dump is still running after 2 minutes"; exit 1; }

# Back up first. pg_dump writes with -f: env.sh prints a line to stdout, so never redirect with >.
mkdir -p ~/pagser-backups
BACKUP=~/pagser-backups/pagser-$(date +%Y%m%d-%H%M%S)-${OLD:0:7}.dump
cd packages/server
./env.sh sh -c 'PGPASSWORD="$DB_PASSWORD" pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d pagser -Fc -f "$1"' sh "$BACKUP"
pg_restore --list "$BACKUP" > /dev/null && ls -lh "$BACKUP"
# ...and an off-site copy through dbvault (it exits 0 even on failure, so check what it printed)
VAULT_OUT=$(~/dbvault/env.sh node ~/dbvault/app.js backup pagser 2>&1 || true)
VAULT=$(echo "$VAULT_OUT" | grep -o 'pagser@[0-9TZ-]*' | head -1 || true)
[ -n "$VAULT" ] || { echo "STOP: dbvault backup failed:"; echo "$VAULT_OUT"; exit 1; }
echo "dbvault: $VAULT"

# Apply pending migrations (each file in its own transaction; already-applied ones are skipped)
yarn migrate

cd ~/pagser
yarn build
pm2 reload pagser
sleep 5
pm2 ls | grep -E "pagser"
echo "ROLLBACK_TO=$OLD"
echo "BACKUP=$BACKUP"
echo "DBVAULT=$VAULT"
}
deploy < /dev/null   # stdin closed: nothing inside can read the script
EOF
```

Run it with the output saved, and read the end of the file; don't filter or truncate it while it
runs. It's long: the styles build prints hundreds of Sass deprecation warnings, which are normal.
Paste the block above into a file (e.g. `/tmp/pagser-deploy.sh`) and run
`bash /tmp/pagser-deploy.sh 2>&1 | tee /tmp/pagser-deploy.log`.

Keep `ROLLBACK_TO`, `BACKUP` and `DBVAULT` from the output until the checks pass. **If the output
doesn't end with those three lines, the run stopped early.** Before doing anything else, look at
where it got to (`git log -1` in `~/pagser`, `ls ~/pagser-backups`, `SELECT * FROM schema_migrations`,
and whether the `pagser` uptime in `pm2 ls` changed), then finish only the missing steps.

`yarn migrate` must end with `[migrate] database is up to date`. If it prints `failed, nothing from it
was applied`, the script stops before building: the database is unchanged and the old code is still
running. If the error is `canceling statement due to lock timeout`, something (usually a dbvault
backup) was reading the tables: wait a minute and run the whole deploy command again, which is safe
to repeat. **Keep the `ROLLBACK_TO` from the first run**: the code was already pulled, so the second
run reports the new commit as its starting point. For any other error, report it; don't edit or skip
the migration on the server.

### 3. Check it

```sh
ssh sun bash -s <<'EOF'
check() {
cd ~/pagser/packages/server
curl -s -o /dev/null -w "local: %{http_code}\n" http://127.0.0.1:3080/
curl -s -o /dev/null -w "local api: %{http_code}\n" http://127.0.0.1:3080/api/me
pm2 ls | grep -E "pagser"
./env.sh sh -c 'PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d pagser -X -A -t -c "SELECT name, applied_at FROM schema_migrations ORDER BY name"' | grep -v '^Running'
pm2 logs pagser --lines 40 --nostream
}
check < /dev/null   # stdin closed: nothing inside can read the script
EOF
curl -s -o /dev/null -w "public: %{http_code}\n" "https://pagser.com/?nocache=$(date +%s)"
curl -s -o /dev/null -w "login page: %{http_code}\n" "https://pagser.com/login?nocache=$(date +%s)"
```

Both `pagser` instances must be `online`, each with a restart count that went up by one and not more,
and the logs must show no errors after the reload. Also fetch a page the deploy changed. Report what
shipped (the commit list), which migrations ran, the backup file, and the results of the checks.

## If it's broken: roll back

Code only. Migrations are written so the previous code still works on the migrated schema, so the
database stays as it is:

```sh
ssh sun bash -s <<'EOF'
rollback() {
set -euo pipefail
cd ~/pagser
git reset --keep <ROLLBACK_TO>   # --keep, not --hard: it preserves the instances: 2 change
yarn install --frozen-lockfile
yarn build
pm2 reload pagser
sleep 5; pm2 ls | grep -E "pagser"
}
rollback < /dev/null   # stdin closed: nothing inside can read the script
EOF
```

The server is then behind GitHub; the next deploy's `pull --ff-only` brings it forward once the fix
is pushed. Tell Joseph what failed and that production is on `<ROLLBACK_TO>`.

### Restoring data (last resort)

A restore throws away everything written since the backup (signups, pages, comments). Only with
Joseph's explicit go-ahead, only the `pagser` database, and say which backup you'd use first.

**a. The local dump from the deploy** (`BACKUP=`, taken seconds before the migration). One
transaction: if it fails, nothing changes.

```sh
ssh sun 'cd ~/pagser/packages/server && ./env.sh sh -c '"'"'PGPASSWORD="$DB_PASSWORD" pg_restore -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d pagser --clean --if-exists --single-transaction "$1"'"'"' sh <BACKUP>'
```

**b. A dbvault backup** (off-site; every 2 hours for the last 8 days, daily for the last 30). Use it
when the local dump is missing or older data is needed. It drops and recreates the `pagser` database
and disconnects the app while it runs. It isn't one transaction, and on failure it only prints
`Error restoring pagser.`, so check the tables afterwards. List the points, then restore one (always
`pagser@`, never `all@`):

```sh
ssh sun '~/dbvault/env.sh sh -c '"'"'aws s3 ls "s3://$TF_VAR_db_vault_bucket/backups/"; aws s3 ls "s3://$TF_VAR_db_vault_bucket/daily/"'"'"' | grep -v "^Running"'
ssh sun '~/dbvault/env.sh node ~/dbvault/app.js restore pagser@<timestamp or YYYY-MM-DD>'
```

**After either restore**, bring the schema back in line with the code that's running. A backup from
before a migration has the old schema, while `schema_migrations` (option a keeps it as it was) may
still list the migration as applied. Every migration is safe to rerun, so clear the list and rerun
them all. Then reload so the app drops connections that the restore cut:

```sh
ssh sun bash -s <<'EOF'
resync() {
set -euo pipefail
cd ~/pagser/packages/server
./env.sh sh -c 'PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d pagser -v ON_ERROR_STOP=1 -c "DELETE FROM schema_migrations" 2>/dev/null || true'
yarn migrate
pm2 reload pagser
sleep 5; pm2 ls | grep -E "pagser"
}
resync < /dev/null   # stdin closed: nothing inside can read the script
EOF
```

(If the code was rolled back too, `yarn migrate` only reapplies the migrations that commit has.)

## New environment variables

Only when a change adds or changes a variable in SSM `/pagser/prod/` (Joseph sets those values;
don't create or change SSM parameters yourself). After the normal deploy, reload with the env loaded
fresh, which still only touches the `pagser` app named in `ecosystem.config.cjs`:

```sh
ssh sun 'cd ~/pagser/packages/server && ./env.sh pm2 reload ecosystem.config.cjs --update-env >/dev/null && pm2 ls | grep -E "pagser"'
```

Don't use `--update-env` without `./env.sh` in front: the SSH shell has none of the app's variables.

## Database changes

All schema changes go through migrations, and only on the `pagser` database:

1. **Write the change twice, in the same commit as the code that needs it:**
   - in `packages/server/src/database/tables/*.sql`, so fresh databases (`yarn seed`, tests) get it;
   - as a new file `packages/server/src/database/migrations/NNN_short_name.sql` (next number), for
     existing databases. `yarn migrate` (`src/database/migrate.ts`) runs files not yet listed in the
     `schema_migrations` table, in name order, each in one transaction, and records them.
2. **Rules for migration files:**
   - Never edit a file that has already been applied in production (it's in `schema_migrations`).
   - Safe to run twice: `IF NOT EXISTS` / `IF EXISTS`.
   - Additive, so the previous code keeps working (that's what makes code-only rollback safe): add
     columns with defaults, add indexes. Don't rename or drop a column in the same deploy that stops
     using it; drop it in a later deploy.
   - No data loss: no `DROP TABLE`, `TRUNCATE`, or `DELETE` of user data. The only acceptable deletes
     remove rows that are true duplicates of other rows (as `001` does for ratings).
   - If existing data could make it fail (a new unique index), check for that in the file and
     `RAISE EXCEPTION` with a clear message rather than deleting or changing anyone's data.
3. **Test it locally against the production schema** (structure only, no user data leaves the server):
   ```sh
   ssh sun 'cd ~/pagser/packages/server && ./env.sh sh -c '"'"'PGPASSWORD="$DB_PASSWORD" pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d pagser --schema-only --no-owner --no-privileges'"'"' < /dev/null | grep -v "^Running"' > /tmp/pagser-prod-schema.sql
   createdb -h localhost -U postgres pagser_prodclone
   psql -h localhost -U postgres -d pagser_prodclone -v ON_ERROR_STOP=1 -f /tmp/pagser-prod-schema.sql
   cd packages/server && ./env.sh DB_TARGET=test DB_TEST_PORT=5432 DB_TEST_DATABASE=pagser_prodclone npx tsx src/database/migrate.ts
   dropdb -h localhost -U postgres pagser_prodclone
   ```
   Run it twice (the second run must say "up to date"). For data-dependent checks, run read-only
   counting queries on production (`BEGIN READ ONLY; … ROLLBACK;`) instead of copying data.
4. Deploy as above: the backup and `yarn migrate` are part of every deploy.

Read-only queries on production use the same pattern as the checks in step 3 of the deploy, with
`-c "<query>"`. Print counts and schema, not users' data.

## History

- `001_schema_sync.sql`: production was created before several changes to `tables/*.sql` were applied
  to it. Most importantly, it lacked `email_codes.attempts`, so every signup failed at code
  verification (`column "attempts" does not exist` in the logs) until this ran. It also adds the
  comment/rating indexes, the per-type page URL uniqueness, one rating per user, and case-insensitive
  usernames. Checked against production on 2026-11-27: no duplicates or conflicting data, so it
  deletes nothing there.

## Known, not part of deploys

- nginx allows 30 MB request bodies; the app allows 50 MB attachments, so 30–50 MB uploads get a 413
  from nginx. Fixing it means editing `/etc/nginx/conf.d/pagser.conf`: Joseph's call.

## First-time or one-off things

Setting up a new server, changing nginx or TLS, adding a domain, changing how PM2 starts the app
(including the instance count), or restoring a backup are not deploys. Describe what would need to
change and let Joseph do it or approve each step.
