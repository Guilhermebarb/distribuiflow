# Checklist de preparação para produção

Marque cada item antes de colocar uma empresa real no sistema. Itens marcados **[OK]** já estão prontos no código; os demais dependem de configuração, contratação ou validação.

## Código e testes
- [OK] Testes da API passando contra PostgreSQL real (68/68), incluindo concorrência
- [OK] CI configurado (`.github/workflows/ci.yml`) com PostgreSQL real e build das imagens
- [ ] CI rodando verde no repositório remoto (requer publicar o repositório)
- [ ] `docker compose up` validado no servidor de homologação
- [ ] Testes E2E da interface para os fluxos críticos (pendência)

## Infraestrutura
- [ ] Servidor/host escolhido; PostgreSQL 17 gerenciado ou em container com volume persistente
- [ ] Ambientes separados: homologação e produção (bancos e segredos diferentes)
- [ ] Domínio + HTTPS (proxy reverso) — ver [implantação](implantacao.md#https-proxy-reverso)
- [ ] Portas 3333 e 5432 inacessíveis pela internet
- [ ] `NODE_ENV=production`, `COOKIE_SECURE=true`, `WEB_ORIGIN`/`APP_PUBLIC_URL` com o domínio real
- [ ] Segredos fortes e únicos (`POSTGRES_PASSWORD`, `PIX_WEBHOOK_SECRET`) fora do git
- [ ] `EXPOSE_DOCS=false` (ou documentação protegida)

## Dados e backup
- [ ] Backup diário (`scripts/backup.sh`) agendado
- [ ] Cópia dos backups para fora do servidor, com versionamento
- [ ] Teste de restauração (`scripts/restore-test.sh`) executado com sucesso e agendado semanalmente
- [ ] PITR ativado (se banco gerenciado)
- [ ] Seed de demonstração **não** executado em produção

## Monitoramento
- [ ] Monitor externo em `/api/health` (1 min) com alerta
- [ ] Logs enviados a um agregador e retidos conforme a política
- [ ] Alertas: 5xx, disco, backup ausente
- [ ] Rastreamento de erros (Sentry ou similar) — pendência

## E-mail
- [ ] `MAIL_PROVIDER=smtp` configurado e testado (recuperação de senha chegando)
- [ ] SPF, DKIM e DMARC no domínio do remetente

## Segurança
- [OK] Senhas Argon2id, sessões com hash, CSRF, rate limit, Helmet, RBAC no servidor, auditoria
- [OK] Verificação em duas etapas disponível e obrigatória para o painel da plataforma
- [ ] Administrador da plataforma com 2FA ativo e códigos de recuperação guardados
- [ ] `MFA_ENCRYPTION_KEY` guardada com os backups (fora do servidor)
- [ ] `npm audit` revisado e dependências atualizadas
- [ ] Revisão de segurança/pentest externo antes de escala comercial

## Legal / LGPD
- [ ] Termos de uso, política de privacidade e contrato SaaS (revisados por advogado) publicados e ligados no cadastro
- [ ] Política de retenção e exclusão de dados (inclusive após cancelamento da assinatura)
- [ ] Canal de atendimento ao titular de dados e encarregado (DPO) definidos
- [ ] Contratos de operador com subprocessadores (hospedagem, e-mail, PSP, provedor fiscal)

## Fiscal (antes de emitir notas)
- [OK] Adaptador de teste bloqueado em produção (não emite nota falsa)
- [ ] Provedor fiscal contratado e adaptador implementado
- [ ] Certificado A1 e credenciamento SEFAZ da empresa
- [ ] Parametrização tributária validada pelo contador
- [ ] Todos os cenários homologados (venda, devolução, cancelamento, inutilização, contingência)

## Pagamentos
- [OK] Webhook Pix com assinatura, idempotência e conferência de valor
- [ ] PSP contratado, adaptador implementado e homologado
- [ ] Decidir se o Pix manual fica permitido (`Configurações › Operação`)

## Operação do piloto
- [ ] Cadastro da empresa piloto, usuários e perfis revisados
- [ ] Importação de produtos (CSV) conferida: embalagens, preços, NCM
- [ ] Inventário inicial lançado e aprovado
- [ ] Treinamento: PDV (atalhos), caixa (abertura/sangria/fechamento), central de pedidos, financeiro
- [ ] Canal de suporte definido para o cliente
