-- Hand-written (Prisma does not manage roles or grants). Spec 000 §3.5.
--
-- "denul_app" is the group role whose privileges the running application gets. The actual login
-- users (e.g. denul_app_user) are created per environment and made members of it; they are never
-- created in migrations, because they carry passwords. Migrations run as the schema owner.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'denul_app') THEN
    CREATE ROLE denul_app NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO denul_app;

-- Every table/sequence the owner creates from now on is usable by the app (data only, no DDL).
-- Tables that need tighter rules (e.g. append-only audit_log) REVOKE in their own migration.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO denul_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO denul_app;
