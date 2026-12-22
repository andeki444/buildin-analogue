#!/bin/sh
# A non-executable init file is sourced by the postgres entrypoint.
(
set -eu

psql --set=ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_password APP_DB_PASSWORD
CREATE ROLE dubl LOGIN PASSWORD :'app_password';
ALTER DATABASE dubl OWNER TO dubl;
REVOKE CONNECT ON DATABASE dubl FROM PUBLIC;
SQL
)
