# WA Connect

Plataforma SaaS greenfield para conexão, administração e operação centralizada de múltiplas contas WhatsApp utilizando **Baileys (`@whiskeysockets/baileys` v7.2.4)**, **Node.js + Express + WebSockets**, **SQLite (WAL)** e **React + TypeScript + Tailwind CSS v4**.

---

## 1. Decisões Arquiteturais

1. **Runtime Persistente (Não-Serverless)**:
   O motor WhatsApp do Baileys mantém sockets WebSocket Noise/Signal de longa duração e estado criptográfico em memória e disco. Por isso, a aplicação roda em servidor Node.js persistente (`server.ts` na porta `3000`) com suporte a graceful shutdown (`SIGINT`/`SIGTERM`) e recuperação automática de sessões no boot.
2. **Armazenamento Relacional + Estado Signal Atômico**:
   - Banco principal da aplicação em **SQLite** (`better-sqlite3`) com `journal_mode = WAL`, `foreign_keys = ON` e transações ACID.
   - Credenciais Signal/Baileys isoladas por instância usando `useSqliteAuthState` nativo do Baileys v7 (`./data/sessions/<instanceId>.auth.db`), garantindo transações atômicas (`BEGIN IMMEDIATE`) e isolamento entre contas.
3. **Domínios Desacoplados**:
   - **Identidade e Acesso (`src/server/domains/auth/`)**: claim atômico de primeiro administrador, hash `scrypt` + salt aleatório de 16 bytes + `timingSafeEqual`, tokens opacos SHA-256 em memória no cliente (`Authorization: Bearer`), RBAC (`admin`, `operator`, `viewer`) e isolamento por instância (`instance_members`).
   - **Motor WhatsApp (`src/server/domains/whatsapp/`)**: gerenciamento de sockets sem listeners duplicados, sem heartbeat concorrente ao nativo do Baileys, resolução unificada `PN / LID / Group JID` (`AddressResolver`), coordenação de concorrência por mutex + lease em banco (`SessionLockManager`), backoff exponencial controlado e limpeza segura em `DisconnectReason.loggedOut`.
   - **Mensagens (`src/server/domains/messages/`)**: máquina de estados auditável (`queued -> sending -> sent -> delivered -> read` / `failed`), impedindo regressões e exigindo evidência (`messages.update` / `message-receipt.update`) antes de exibir `delivered` ou `read`.
   - **Contatos (`src/server/domains/contacts/`)**: unificação de identidade por JID canônico, pesquisa, tags e notas.
   - **Operação (`src/server/domains/operations/`)**: métricas reais, diagnósticos de memória/sockets/DB, logs estruturados com redação de segredos (`pino`), trilha de auditoria e backup online via SQLite Backup API.
4. **Tempo Real (`src/server/realtime/wsHub.ts`)**:
   WebSocket `/ws` autenticado via handshake `{ type: "auth", token }` (sem tokens na URL), transmitindo deltas (`instance:updated`, `instance:qr`, `message:upsert`, `message:status`, `conversation:updated`) respeitando o isolamento de acesso de cada usuário.

---

## 2. Modelo de Dados

Tabelas principais em `src/server/db/database.ts`:

- `users`: contas de acesso (`id`, `name`, `email`, `password_hash`, `role`, `active`, timestamps).
- `user_sessions`: sessões autenticadas com hash SHA-256 do token, expiração e revogação.
- `instances`: contas WhatsApp (`id`, `name`, `owner_user_id`, `phone_number`, `jid`, `lid`, `status`, `health_status`, `qr_code`, `last_error`, `reconnect_attempts`, `process_lock_id`, `process_lock_until`).
- `instance_members`: autorização granular (`operate` | `view`) por usuário e instância.
- `lid_pn_mappings`: mapeamento persistente entre `@lid` e `@s.whatsapp.net`.
- `contacts`: cadastro de contatos e grupos por instância (`canonical_jid`, `pn_jid`, `lid_jid`, `tags_json`, `notes`).
- `conversations`: conversas com contagem de não lidas, preview e arquivamento.
- `messages`: histórico completo de texto e anexos com identificador do provedor e estado atual.
- `message_state_transitions`: auditoria de cada mudança de estado (`from_status`, `to_status`, `source_event`, `evidence_json`, `failure_reason`, `occurred_at`).
- `audit_logs`, `system_logs`, `app_settings`: observabilidade, auditoria administrativa e parâmetros do workspace.

---

## 3. APIs Principais

- **Saúde & Auth**: `GET /api/health`, `GET /api/auth/status`, `POST /api/auth/bootstrap`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Usuários (Admin)**: `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id`
- **Dashboard & Relatórios**: `GET /api/dashboard/metrics`, `GET /api/reports/summary`
- **Instâncias**: `GET /api/instances`, `POST /api/instances`, `GET /api/instances/:id`, `POST /api/instances/:id/connect`, `POST /api/instances/:id/disconnect`, `DELETE /api/instances/:id`, `GET/POST /api/instances/:id/members`
- **Conversas & Mensagens**: `GET /api/conversations`, `POST /api/conversations/start`, `GET /api/conversations/:id/messages`, `POST /api/conversations/:id/read`, `POST /api/conversations/:id/archive`, `POST /api/instances/:id/messages`, `GET /api/messages/:id/transitions`, `GET /api/media/:instanceId/:filename`
- **Contatos**: `GET /api/contacts`, `POST /api/contacts`, `PATCH /api/contacts/:id`
- **Operação**: `GET /api/operations/diagnostics`, `GET /api/operations/logs`, `GET /api/operations/audit`, `GET/POST /api/operations/backups`, `GET /api/operations/backups/:filename`, `GET/PUT /api/settings`

---

## 4. Variáveis de Ambiente

Documentadas em `.env.example`:

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | Porta HTTP/WebSocket do servidor |
| `NODE_ENV` | `development` | `development` ou `production` |
| `APP_URL` | `http://localhost:3000` | URL base da aplicação |
| `DATA_DIR` | `./data` | Diretório raiz de persistência |
| `DATABASE_PATH` | `./data/wa-connect.db` | Caminho do banco SQLite |
| `SESSIONS_DIR` | `./data/sessions` | Bancos `*.auth.db` do Baileys por instância |
| `MEDIA_DIR` | `./data/media` | Arquivos enviados e recebidos |
| `BACKUPS_DIR` | `./data/backups` | Backups gerados pelo painel |
| `WA_RECONNECT_BASE_MS` | `2000` | Delay base do backoff exponencial |
| `WA_RECONNECT_MAX_MS` | `60000` | Teto máximo de backoff |
| `WA_MAX_RECONNECT_ATTEMPTS` | `12` | Limite de tentativas de reconexão |
| `LOG_LEVEL` | `info` | Nível do logger Pino |

---

## 5. Instalação, Testes e Deploy

### Desenvolvimento Local
```bash
npm install
npm run dev
```
Acesse `http://localhost:3000` e conclua o **Setup Inicial** criando a conta administradora.

### Testes Automatizados e Build
```bash
npm run lint
npm test
npm run build
```

### Deploy com Docker (Infraestrutura Persistente)
```bash
docker compose up -d --build
```
O volume `wa_connect_data` persiste banco de dados, credenciais Baileys, mídias e backups em `/app/data`.

---

## 6. Publicação no GitHub (`wa-connect`)

Caso este ambiente não possua credenciais GitHub remotas configuradas:
```bash
git remote add origin git@github.com:<seu-usuario>/wa-connect.git
git push -u origin main
```
