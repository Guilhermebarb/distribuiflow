-- Segunda camada de isolamento entre empresas (Row Level Security).
-- Com "app.tenant_id" marcado (requisições de empresa), cada tabela com "tenantId" só mostra
-- e só aceita gravar linhas dessa empresa. Sem marca (login, painel da plataforma, webhooks,
-- rotinas automáticas), o acesso segue como antes. Superusuário ignora RLS: o sistema deve
-- conectar com um usuário comum (ver scripts/db-app-role.sh); migrações e backup usam o dono.
-- Tabelas novas com "tenantId": incluir a mesma política (há teste que confere).
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND tb.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true)) WITH CHECK (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;
