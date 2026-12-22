#!/usr/bin/env bash
# Turns on visitor counts: Umami, on this box (docker-compose.yml `umami`, the Caddyfile routes).
# Run once; safe to run again (it skips what's already done).
#   sudo /opt/snickerdoodle/kit/bin/setup-stats.sh
#
# What it does:
#   1. writes /etc/snickerdoodle/umami.env (root-only): Umami's own database login and secrets, made here
#   2. makes Umami's OWN database + login in the on-box Postgres — it can't read the shop's database
#      (the shop's database stops letting just any login connect; the shop's own login is the owner)
#   3. adds `stats` to COMPOSE_PROFILES in box.env, so deploys and reboots keep it running
#   4. starts Umami (its first start sets up its tables)
#   5. replaces Umami's well-known first password with a long random one, kept ONLY in
#      /etc/snickerdoodle/umami-admin-password (root-only) — never printed
#   6. adds the website with the id the site's tracker uses (src/lib/analytics.ts UMAMI_WEBSITE_ID)
#   7. reloads Caddy so /pulse.js and /pulse/api/send reach Umami, and checks them
# Umami's database is NOT in the nightly backups (bin/backup-db.sh): visitor counts only.
source "$(dirname "$0")/lib.sh"
need_root
load_box_env

# keep in step with src/lib/analytics.ts (a test checks they match)
WEBSITE_ID=dd4f61ed-b04e-4cc2-86a9-751374f430f1
UMAMI_ENV=/etc/snickerdoodle/umami.env
ADMIN_PW_FILE=/etc/snickerdoodle/umami-admin-password

[[ ",${COMPOSE_PROFILES:-}," == *,local-db,* ]] || die "visitor counts need the on-box database (COMPOSE_PROFILES=local-db)"
umask 077

# ── 1. Umami's settings ──────────────────────────────────────────────────────────────────────────
if [ ! -s "$UMAMI_ENV" ]; then
  log "writing $UMAMI_ENV"
  {
    printf 'DATABASE_URL=postgresql://umami:%s@db:5432/umami\n' "$(openssl rand -hex 24)"
    printf 'APP_SECRET=%s\n' "$(openssl rand -hex 32)"
    printf 'TWO_FACTOR_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)"
  } > "$UMAMI_ENV.tmp"
  chmod 600 "$UMAMI_ENV.tmp"
  mv "$UMAMI_ENV.tmp" "$UMAMI_ENV"
fi
db_pw="$(sed -n 's#^DATABASE_URL=postgresql://umami:\([0-9a-f]*\)@.*#\1#p' "$UMAMI_ENV")"
[ -n "$db_pw" ] || die "$UMAMI_ENV has no Umami database password"

# ── 2. its own database ──────────────────────────────────────────────────────────────────────────
dc up -d --wait db
psql_admin() { dc exec -T db psql -U snickerdoodle -d "$1" -v ON_ERROR_STOP=1 -qtA; }
log "making Umami's own database and login"
# the password goes in on stdin, never on a command line
psql_admin postgres <<SQL >/dev/null
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'umami') THEN
    CREATE ROLE umami LOGIN PASSWORD '$db_pw';
  ELSE
    ALTER ROLE umami LOGIN PASSWORD '$db_pw';
  END IF;
END \$\$;
SELECT 'CREATE DATABASE umami OWNER umami' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'umami')
\gexec
REVOKE ALL ON DATABASE umami FROM PUBLIC;
GRANT CONNECT ON DATABASE umami TO umami;
REVOKE CONNECT ON DATABASE snickerdoodle FROM PUBLIC;
SQL

# ── 3. keep it on through deploys and reboots ────────────────────────────────────────────────────
if [[ ",${COMPOSE_PROFILES}," != *,stats,* ]]; then
  log "adding stats to COMPOSE_PROFILES in $BOX_ENV"
  sed -i "s/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=${COMPOSE_PROFILES},stats/" "$BOX_ENV"
  export COMPOSE_PROFILES="${COMPOSE_PROFILES},stats"
fi

# ── 4. start it ──────────────────────────────────────────────────────────────────────────────────
log "starting Umami (the first start sets up its tables — about a minute)"
dc up -d --wait umami || die "Umami did not come up healthy — check: sudo docker logs snickerdoodle-umami-1"

# ── 5. its first password → a long random one, root-only ────────────────────────────────────────
psql_umami() { dc exec -T db psql -U snickerdoodle -d umami -v ON_ERROR_STOP=1 -qtA; }
if [ ! -s "$ADMIN_PW_FILE" ]; then
  log "setting Umami's sign-in password (kept in $ADMIN_PW_FILE)"
  pw="$(openssl rand -base64 30 | tr -dc 'A-Za-z0-9' | head -c 28)"
  [ "${#pw}" -ge 24 ] || die "could not make a password"
  # bcrypt ($2b$10$), which Umami checks sign-ins against — the box's own Python, the password on stdin
  hash="$(printf '%s' "$pw" | python3 -W ignore -c 'import crypt,sys; print(crypt.crypt(sys.stdin.read(), crypt.mksalt(crypt.METHOD_BLOWFISH, rounds=1024)))')"
  [[ "$hash" == \$2* ]] || die "could not hash the password"
  n="$(psql_umami <<SQL
UPDATE "user" SET password = '$hash', updated_at = now() WHERE username = 'admin' AND deleted_at IS NULL RETURNING 1;
SQL
)"
  [ "$(grep -c 1 <<<"$n")" = 1 ] || die "Umami has no admin user to set the password on"
  printf '%s\n' "$pw" > "$ADMIN_PW_FILE.tmp" && chmod 600 "$ADMIN_PW_FILE.tmp" && mv "$ADMIN_PW_FILE.tmp" "$ADMIN_PW_FILE"
  unset pw hash
fi

# ── 6. the website ───────────────────────────────────────────────────────────────────────────────
log "adding the website to Umami"
psql_umami <<SQL >/dev/null
INSERT INTO website (website_id, name, domain, user_id, created_by, created_at, updated_at)
SELECT '$WEBSITE_ID', 'snickerdoodle', '${SITE_DOMAIN}', user_id, user_id, now(), now()
FROM "user" WHERE username = 'admin'
ON CONFLICT (website_id) DO NOTHING;
SQL

# ── 7. Caddy: the tracker and the address it posts to ────────────────────────────────────────────
log "reloading Caddy"
dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 \
  || dc up -d --force-recreate caddy
sleep 2
code="$(curl -s -o /dev/null -w '%{http_code}' "https://$SITE_DOMAIN/pulse.js")"
[ "$code" = 200 ] || die "https://$SITE_DOMAIN/pulse.js answered $code, not 200"
code="$(curl -s -o /dev/null -w '%{http_code}' "https://$SITE_DOMAIN/pulse/api/auth/login")"
[ "$code" != 200 ] || die "Umami's sign-in is reachable on the shop's address — it must not be"

log "visitor counts are on. Umami's screens: https://stats.$SITE_DOMAIN (once that name points at this box)"
log "sign in as admin; the password: sudo cat $ADMIN_PW_FILE"
