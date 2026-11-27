-- Modelo usado por scripts/db-app-role.sh e pela preparação dos testes.
-- __APP_USER__ e __APP_PASSWORD__ são substituídos (só letras, números e _).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__APP_USER__') THEN
    CREATE ROLE __APP_USER__ LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '__APP_PASSWORD__';
  ELSE
    ALTER ROLE __APP_USER__ LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '__APP_PASSWORD__';
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO __APP_USER__', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO __APP_USER__;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO __APP_USER__;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO __APP_USER__;
-- Tabelas criadas pelas próximas migrações (feitas pelo dono) já nascem com as permissões.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO __APP_USER__;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO __APP_USER__;
-- O sistema não mexe no histórico de migrações.
REVOKE ALL ON TABLE "_prisma_migrations" FROM __APP_USER__;
-- Auditoria só aceita registros novos: a aplicação não altera nem apaga o histórico (rastro de segurança).
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "audit_logs" FROM __APP_USER__;
-- Estatística de consultas (consultas lentas no Painel da plataforma › Saúde). Só funciona quando o
-- PostgreSQL carrega pg_stat_statements (docker-compose.yml); em outros ambientes não faz nada.
DO $$ BEGIN CREATE EXTENSION IF NOT EXISTS pg_stat_statements; EXCEPTION WHEN OTHERS THEN NULL; END $$;
