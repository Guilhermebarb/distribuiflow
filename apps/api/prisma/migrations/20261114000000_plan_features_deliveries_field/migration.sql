-- Planos: Entregas e rotas (Pro e Business) e Vendedor externo (Business).
INSERT INTO "plan_features" ("id", "planId", "featureKey", "enabled")
SELECT 'pf_' || substr(md5(p."id" || f.k), 1, 21), p."id", f.k, true
FROM "plans" p
JOIN (VALUES ('pro', 'deliveries'), ('business', 'deliveries'), ('business', 'field_sales')) AS f(code, k) ON f.code = p."code"
ON CONFLICT ("planId", "featureKey") DO NOTHING;
