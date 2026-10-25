# Instagram — conexão do parceiro: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O parceiro cujo plano Kraken inclui Instagram Stories conecta o Instagram da marca. O Kraken guarda o token criptografado e o mantém renovado.

**Architecture:** Um módulo novo, `apps/api/src/instagram/`, com estas partes:
- configuração;
- criptografia (AES-256-GCM, com `node:crypto`);
- cliente HTTP da Meta, com `fetch` injetável;
- rotas do parceiro (OAuth);
- rotas chamadas pela Meta (desautorização e exclusão de dados);
- rotina horária de renovação, iniciada em `server.ts`.

No banco: uma tabela nova e uma coluna nova em `kraken_plans`. No web: um painel em Configurações e uma caixa em Planos Kraken.

**Tech Stack:** Fastify 5, Drizzle 0.45 com Postgres (PGlite nos testes), zod 4, Vitest, React 19 com Testing Library. Sem dependências novas.

**Spec:** `docs/superpowers/specs/2026-10-25-instagram-conexao-design.md`

## Global Constraints

- Sem dependência nova: só `fetch` e `node:crypto`.
- Permissões: `instagram_business_basic,instagram_business_content_publish`.
- Autorização em `https://www.instagram.com/oauth/authorize`.
- Token curto: POST `https://api.instagram.com/oauth/access_token`.
- Token longo: GET `https://graph.instagram.com/access_token?grant_type=ig_exchange_token`.
- Renovação: GET `https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token`.
- Perfil: `https://graph.instagram.com/<GRAPH_VERSION>/me?fields=user_id,username,account_type`, com `GRAPH_VERSION = 'v26.0'` numa única constante.
- O token nunca aparece em log, em resposta da API nem no banco sem criptografia. Envelope: `v1:<iv>:<tag>:<dados>`, em base64.
- Variáveis: `PUBLIC_URL`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_TOKEN_KEY` (32 bytes em base64). As quatro definidas ligam o recurso. Nenhuma definida o desliga. Só algumas definidas é erro em `loadConfig`.
- Redirect URI: `${PUBLIC_URL}/api/partner/instagram/callback`.
- Cookie de estado: `kraken_ig_state`, httpOnly, sameSite lax, 10 min, path `/api/partner/instagram`, `secure = cookieSecure`.
- Renovação: janela de 14 dias, idade mínima de 24h, próxima checagem a cada 12h, nova tentativa em 1h.
- Erro terminal da Meta: HTTP 400/401/403 com código 190. Todo o resto é tentar de novo.
- Códigos de retorno do callback, em `?instagram=erro&motivo=`: `estado_invalido`, `permissao_publicacao`, `conta_nao_profissional`, `ja_conectada`, `plano_sem_instagram`, `falha_meta`. Também `?instagram=ok` e `?instagram=cancelado`.
- Não mexer em nada existente da TV, das assinaturas nem das mídias.
- Textos de interface em português, código e nomes de teste em inglês, como no resto do repositório.

## Review Focus

1. **Código com `#_` no final:** vem assim da Meta e deve ser removido antes da troca. Teste na Task 5.
2. **Callback repetido** (atualizar a página ou voltar no navegador): o cookie de estado já foi apagado, então a segunda chamada redireciona com `estado_invalido` e não grava nada. Teste na Task 5.
3. **Vazamento de token:**
   - erro da Meta com o token na URL: a mensagem do `MetaError` não contém o token. Teste na Task 4.
   - a resposta de `GET /api/partner/instagram` não tem nenhum campo de token. Teste na Task 5.
4. **Outro parceiro:** o gerente B não vê nem desconecta a conexão do parceiro A. Teste na Task 5.
5. **Plano muda durante o login:** o callback refaz a checagem, redireciona com `plano_sem_instagram` e não grava nada. Teste na Task 5.

---

### Task 1: Configuração do Instagram

**Files:**
- Modify: `apps/api/src/config.ts`
- Test: `apps/api/test/config.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface InstagramConfig { appId: string; appSecret: string; tokenKey: Buffer; publicUrl: string; redirectUri: string }
  // Config ganha:
  instagram: InstagramConfig | null
  ```

- [ ] **Step 1: Write the failing tests** em `config.test.ts`:
  - `instagram is null when none of the four variables is set`: `loadConfig({})` resulta em `instagram === null`.
  - `instagram is configured when all four are set`:
    - entrada: `PUBLIC_URL='https://ads.example.com/'`, `INSTAGRAM_APP_ID='123'`, `INSTAGRAM_APP_SECRET='s'` e `INSTAGRAM_TOKEN_KEY` igual a `Buffer.alloc(32, 7).toString('base64')`;
    - espera `publicUrl === 'https://ads.example.com'` (sem a barra final);
    - espera `redirectUri === 'https://ads.example.com/api/partner/instagram/callback'`;
    - espera `tokenKey.length === 32`.
  - `partial instagram configuration throws`: só `INSTAGRAM_APP_ID` lança erro com a mensagem `/Instagram/`.
  - `token key must decode to 32 bytes`: chave de 16 bytes lança `/INSTAGRAM_TOKEN_KEY/`.
- [ ] **Step 2:** `pnpm --filter @kraken/api exec vitest run test/config.test.ts`. Expected: os 4 novos FAIL.
- [ ] **Step 3:** Implementar `loadInstagram(env): InstagramConfig | null` em `config.ts` e chamar em `loadConfig`. `PUBLIC_URL` precisa ser uma URL válida para `new URL`.
- [ ] **Step 4:** Rodar o mesmo comando. Expected: PASS.
- [ ] **Step 5: Commit**, junto com o spec e este plano:
  ```bash
  git add apps/api/src/config.ts apps/api/test/config.test.ts docs/superpowers/specs/2026-10-25-instagram-conexao-design.md docs/superpowers/plans/2026-10-25-instagram-conexao.md
  git commit -m "feat(api): Instagram integration settings from the environment"
  ```

### Task 2: Criptografia do token

**Files:**
- Create: `apps/api/src/instagram/crypto.ts`
- Test: `apps/api/test/instagram-crypto.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function sealToken(key: Buffer, plain: string): string // 'v1:' + base64(iv12) + ':' + base64(tag16) + ':' + base64(ct)
  export function openToken(key: Buffer, sealed: string): string // throws on tamper, wrong key or unknown version
  ```

- [ ] **Step 1: Write the failing tests:**
  - `round-trips`: `openToken(k, sealToken(k, 'IGAA-secret')) === 'IGAA-secret'`.
  - `uses a fresh iv`: duas chamadas de `sealToken` com o mesmo texto dão resultados diferentes.
  - `does not contain the plain token`: o resultado não contém `'IGAA-secret'`.
  - `rejects tampering`: trocar um caractere da parte de dados faz `openToken` lançar erro.
  - `rejects a wrong key or version`: chave diferente lança erro; prefixo `v2:` lança erro.
- [ ] **Step 2:** `pnpm --filter @kraken/api exec vitest run test/instagram-crypto.test.ts`. Expected: FAIL (módulo inexistente).
- [ ] **Step 3:** Implementar com `createCipheriv('aes-256-gcm', key, randomBytes(12))`.
- [ ] **Step 4:** Rodar de novo. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(api): encrypt Instagram tokens at rest"` com os dois arquivos.

### Task 3: Banco, recurso no plano Kraken e caixa no admin

**Files:**
- Modify: `apps/api/src/db/schema.ts` (`krakenPlans` e a tabela nova)
- Create: `apps/api/drizzle/0021_*.sql` e o snapshot, gerados por `pnpm --filter @kraken/api db:generate`
- Modify: `apps/api/src/kraken-plans/routes.ts` (`Fields`)
- Modify: `apps/web/src/types.ts` (`KrakenPlan`) e `apps/web/src/pages/admin/KrakenPlans.tsx`
- Test: `apps/api/test/kraken-plans.test.ts`, `apps/api/test/schema.test.ts` e `apps/web/test/kraken-plans.test.tsx`

**Interfaces:**
- Produces:
  - `krakenPlans.instagramStories`: `boolean('instagram_stories').notNull().default(false)`.
  - `instagramConnections`, tabela `instagram_connections`:
    - `partnerId` (uuid, PK, FK `partners.id`, `onDelete: 'cascade'`);
    - `igUserId` (text, notNull, unique), vindo do `user_id` de `/me`;
    - `igAppUserId` (text, notNull), o `user_id` da troca do código. Guardado para que a desautorização encontre a conta por qualquer um dos dois IDs;
    - `username` (text, notNull);
    - `accountType` (text, notNull);
    - `tokenCiphertext` (text, notNull);
    - `tokenExpiresAt` e `tokenRefreshedAt` (timestamptz, notNull);
    - `status` (text, enum `['connected','needs_reconnect']`, default `'connected'`, com check);
    - `lastError` (text, nullable);
    - `nextCheckAt` (timestamptz, notNull);
    - `connectedByUserId` (uuid, FK `users.id`, `onDelete: 'set null'`, nullable);
    - `connectedAt` (timestamptz, notNull);
    - `...timestamps`.
  - `export const INSTAGRAM_STATUSES = ['connected', 'needs_reconnect'] as const`.
  - API: `instagramStories: z.boolean()` em `Fields`, aceito no POST e no PATCH; aparece em toda resposta de plano.
  - Web: `KrakenPlan.instagramStories: boolean`.

- [ ] **Step 1: Write the failing tests:**
  - API `admin turns Instagram Stories on and off for a Kraken plan`:
    - um POST sem o campo resulta em `instagramStories: false`;
    - um PATCH com `{ instagramStories: true }` resulta em `true`.
  - Schema: a migração cria `instagram_connections` (seguir o padrão de `schema.test.ts`).
  - Web `Kraken plans: toggles Instagram Stories`: marcar a caixa "Inclui Instagram Stories" e salvar envia `instagramStories: true` no corpo.
- [ ] **Step 2:** `pnpm --filter @kraken/api exec vitest run test/kraken-plans.test.ts test/schema.test.ts` e `pnpm --filter @kraken/web exec vitest run test/kraken-plans.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Editar o schema e rodar `pnpm --filter @kraken/api db:generate`. Conferir que o SQL gerado só faz `CREATE TABLE`, `ADD COLUMN` e constraints, sem `DROP`.
- [ ] **Step 4:** Adicionar o campo nas rotas, no tipo e no formulário. Na lista de planos, a linha mostra "· Instagram Stories" quando o recurso está ligado.
- [ ] **Step 5:** Rodar os testes do Step 2. Expected: PASS.
- [ ] **Step 6:** `git commit -m "feat: Instagram Stories as a Kraken plan feature, and the connections table"`.

### Task 4: Cliente da Meta

**Files:**
- Create: `apps/api/src/instagram/graph.ts`
- Create: `apps/api/test/helpers/meta.ts`
- Test: `apps/api/test/instagram-graph.test.ts`

**Interfaces:**
- Consumes: `InstagramConfig` (Task 1).
- Produces:
  ```ts
  export const GRAPH_VERSION = 'v26.0';
  export const SCOPES = ['instagram_business_basic', 'instagram_business_content_publish'] as const;
  export type Fetch = typeof fetch;
  export class MetaError extends Error { readonly kind: 'terminal' | 'retry'; readonly code?: number }
  export function authorizeUrl(cfg: InstagramConfig, state: string): string;
  export function cleanCode(raw: string): string; // remove o '#_' final
  export function exchangeCode(cfg: InstagramConfig, code: string, f: Fetch): Promise<{ accessToken: string; userId: string; permissions: string[] }>;
  export function exchangeLongLived(cfg: InstagramConfig, shortToken: string, f: Fetch): Promise<{ accessToken: string; expiresIn: number }>;
  export function getProfile(token: string, f: Fetch): Promise<{ userId: string; username: string; accountType: string }>;
  export function refreshLongLived(token: string, f: Fetch): Promise<{ accessToken: string; expiresIn: number }>;
  ```
  - Helper de teste:
    ```ts
    export function fakeFetch(routes: Record<string, (url: URL, init?: RequestInit) => { status?: number; body: unknown }>): Fetch & { calls: { url: string; body?: string }[] }
    ```
    A chave é `METHOD host+pathname`, por exemplo `'POST api.instagram.com/oauth/access_token'`. Rota sem correspondência lança erro.
- Regras:
  - `exchangeCode` aceita a resposta com `data[0]` ou plana, e converte `user_id` para string. `permissions` vem em CSV.
  - Resposta que não é 2xx vira `MetaError`:
    - `terminal` quando o status é 400, 401 ou 403 e `body.error?.code === 190 || body.code === 190`;
    - `retry` em todos os outros casos;
    - falha de rede (o `fetch` lança erro) também vira `retry`.
  - A mensagem do erro é `Instagram <operação> falhou (HTTP <status>, código <code>)`. Nunca leva a URL nem o token.

- [ ] **Step 1: Write the failing tests:**
  - `authorizeUrl has the exact params`:
    - host `www.instagram.com`, caminho `/oauth/authorize`;
    - `client_id=123`, `redirect_uri` igual ao do config, `response_type=code`;
    - `scope=instagram_business_basic,instagram_business_content_publish`;
    - `state` igual ao informado.
  - `cleanCode strips the #_ suffix`: `cleanCode('abc#_') === 'abc'` e `cleanCode('abc') === 'abc'`.
  - `exchangeCode posts the form and parses data[0]`:
    - o corpo enviado traz `grant_type=authorization_code`, o `code` e o `redirect_uri`;
    - o retorno tem `permissions` como array e `userId` como string.
  - `exchangeLongLived` e `refreshLongLived` devolvem `{ accessToken, expiresIn }`.
  - `getProfile maps user_id, username, account_type`.
  - `classifies code 190 as terminal and others as retry`:
    - 400 com `{ error: { code: 190 } }` dá `kind === 'terminal'`;
    - 400 com `{ error: { code: 4 } }` dá `retry`;
    - 500 dá `retry`;
    - `fetch` que lança erro dá `retry`.
  - `error messages never contain the token`: `refreshLongLived('IGAA-tok', …)` com resposta 400 lança erro cuja `message` não contém `'IGAA-tok'`.
- [ ] **Step 2:** `pnpm --filter @kraken/api exec vitest run test/instagram-graph.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implementar `graph.ts` e o helper `meta.ts`.
- [ ] **Step 4:** Rodar de novo. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(api): Instagram Login client for the Meta API"`.

### Task 5: Rotas do parceiro (status, conectar, callback, desconectar)

**Files:**
- Create: `apps/api/src/instagram/availability.ts` e `apps/api/src/instagram/routes.ts`
- Modify: `apps/api/src/app.ts` (`AppOptions` e registro das rotas)
- Modify: `apps/api/src/server.ts` (passar `config.instagram`)
- Modify: `apps/api/test/helpers/app.ts` (`createTestApp` aceita `instagram` e `fetch`)
- Test: `apps/api/test/instagram.test.ts`

**Interfaces:**
- Consumes: Tasks 1 a 4.
- Produces:
  ```ts
  // availability.ts
  export type Availability = { available: true } | { available: false; reason: 'nao_configurado' | 'plano' };
  export function instagramAvailability(db: Db, partnerId: string, cfg: InstagramConfig | null): Promise<Availability>;
  // routes.ts
  export interface InstagramDeps { config: InstagramConfig | null; fetch: Fetch; cookieSecure: boolean }
  export const instagramPartnerRoutes: FastifyPluginAsync<{ db: Db; deps: InstagramDeps }>;
  // app.ts — AppOptions ganha:
  instagram?: InstagramConfig | null; fetch?: typeof fetch // padrão: null e globalThis.fetch
  ```
- Endpoints, todos com `requireRole('partner_user')`:
  - **`GET /api/partner/instagram`** devolve `{ available, reason?, connection }`:
    - `connection` é `{ username, accountType, status, expiresAt, lastError, connectedAt }` ou `null`;
    - com `reason = 'plano'`, `connection` vem preenchida se existir;
    - com `reason = 'nao_configurado'`, `connection` é `null`.
  - **`GET /api/partner/instagram/connect`:**
    - não habilitado: 403 com `{ error: 'plano_sem_instagram' }`, ou 404 com `{ error: 'not_configured' }`;
    - habilitado: grava o cookie de estado (32 bytes em base64url) e responde 302 para `authorizeUrl`.
  - **`GET /api/partner/instagram/callback`:**
    - sempre apaga o cookie;
    - responde 302 para `/parceiro/configuracoes?instagram=...`;
    - segue a sequência do spec 5.3, mas o plano é rechecado **antes** de trocar o código. Plano sem o recurso redireciona com `motivo=plano_sem_instagram`;
    - `error=access_denied` redireciona com `cancelado`;
    - qualquer `MetaError` redireciona com `motivo=falha_meta`;
    - sucesso faz upsert por `partnerId` com:
      - `tokenExpiresAt = now + expiresIn`;
      - `tokenRefreshedAt = now`;
      - `nextCheckAt = now + 12h`;
      - `status = connected`, `lastError = null`;
      - `connectedByUserId` = o usuário da sessão;
      - `connectedAt = now`.
    - violação do único em `igUserId` por **outro** parceiro redireciona com `ja_conectada`, sem gravar nada.
  - **`POST /api/partner/instagram/disconnect`:** apaga a linha do parceiro da sessão e devolve `{ ok: true }`.

- [ ] **Step 1: Write the failing tests** em `instagram.test.ts`:
  - **Preparação:**
    - `createTestApp({ instagram: cfg, fetch: meta })`, com `meta = fakeFetch({...})` respondendo:
      - token curto: `user_id 111`, `permissions 'instagram_business_basic,instagram_business_content_publish'`;
      - token longo: `expires_in 5184000`;
      - `/me`: `user_id '999'`, `username 'ironberg'`, `account_type 'BUSINESS'`.
    - um plano Kraken com `instagramStories: true` ligado ao partnerA via `db.update(partners)`.
  - `reports availability by plan`:
    - partnerB (sem plano) recebe `{ available: false, reason: 'plano', connection: null }`;
    - partnerA recebe `available: true`.
  - `reports not configured when the integration is off`: um app com `instagram: null` devolve `reason: 'nao_configurado'`.
  - `connect redirects to Instagram with a state cookie`:
    - 302 com `location` começando por `https://www.instagram.com/oauth/authorize`;
    - `set-cookie` contém `kraken_ig_state=` e `HttpOnly`;
    - o `state` da URL é igual ao valor do cookie.
  - `connect refuses partners whose plan lacks the feature`: gerenteB recebe 403 `plano_sem_instagram`.
  - `callback stores an encrypted connection` (envia `code=abc#_` com o cookie):
    - `location` é `/parceiro/configuracoes?instagram=ok`;
    - o corpo enviado à Meta tem `code=abc`;
    - a linha tem `username 'ironberg'` e `igUserId '999'`;
    - `openToken(cfg.tokenKey, row.tokenCiphertext)` é igual ao token longo;
    - `tokenCiphertext` não contém o token em texto.
  - `status never exposes the token`: o JSON de `GET /api/partner/instagram` não contém o token nem a chave `tokenCiphertext`.
  - `callback with a wrong or missing state stores nothing`: redireciona com `motivo=estado_invalido` e não chama a Meta (`meta.calls.length === 0`).
  - `replaying the callback is refused`: repetir a mesma chamada sem o cookie redireciona com `estado_invalido`.
  - `user cancel`: `?error=access_denied&state=…` redireciona com `instagram=cancelado`.
  - `missing publish permission`: `permissions 'instagram_business_basic'` redireciona com `motivo=permissao_publicacao` e não grava nada.
  - `personal account is refused`: `account_type 'PERSONAL'` redireciona com `motivo=conta_nao_profissional`.
  - `same Instagram account on another partner is refused`:
    - preparação: um terceiro parceiro habilitado já ligado à conta `'999'`;
    - redireciona com `ja_conectada` e a linha do partnerA não é criada.
  - `reconnecting with another account replaces it`: o segundo callback com `/me user_id '1000'` deixa uma única linha para partnerA, com `igUserId '1000'`.
  - `plan removed during login`: com o plano trocado depois do `connect`, o callback redireciona com `motivo=plano_sem_instagram` e não chama a Meta.
  - `meta failure`: token curto respondendo 500 redireciona com `motivo=falha_meta`.
  - `disconnect deletes only the session's partner`:
    - o gerenteB desconectando não afeta a linha do A;
    - o gerenteA desconectando apaga a linha;
    - em seguida o status mostra `connection: null`.
  - `other roles are refused`: admin recebe 403 em `GET /api/partner/instagram`; sem cookie, 401.
- [ ] **Step 2:** `pnpm --filter @kraken/api exec vitest run test/instagram.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implementar `availability.ts`. É uma consulta só: `partners` com left join em `krakenPlans`, olhando `instagramStories`.
- [ ] **Step 4:** Implementar `routes.ts`:
  - comparar o `state` com `timingSafeEqual` sobre buffers de mesmo tamanho; tamanho diferente é inválido;
  - fazer o upsert com `onConflictDoUpdate` em `partnerId`;
  - detectar o conflito de `igUserId` com outro parceiro com um SELECT antes do upsert.
- [ ] **Step 5:** Registrar em `app.ts` com `deps = { config: opts.instagram ?? null, fetch: opts.fetch ?? fetch, cookieSecure }`. Em `server.ts`, passar `instagram: config.instagram`.
- [ ] **Step 6:** Rodar o teste do Step 2 e depois a suíte inteira da API (`pnpm --filter @kraken/api test`). Expected: tudo PASS.
- [ ] **Step 7:** `git commit -m "feat(api): partners connect their Instagram account"`.

### Task 6: Rotas chamadas pela Meta (desautorização e exclusão de dados)

**Files:**
- Create: `apps/api/src/instagram/signed-request.ts`
- Modify: `apps/api/src/instagram/routes.ts` (novo plugin `instagramMetaRoutes`) e `apps/api/src/app.ts` (registro)
- Test: `apps/api/test/instagram-meta-callbacks.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function parseSignedRequest(raw: string, appSecret: string): { userId: string } | null; // base64url "<sig>.<payload>", HMAC-SHA256 do payload com o segredo; algoritmo 'HMAC-SHA256'
  export function deletionCode(appSecret: string, userId: string, day: string): string; // 16 caracteres hex
  export const instagramMetaRoutes: FastifyPluginAsync<{ db: Db; deps: InstagramDeps }>;
  ```
- Endpoints públicos, sem sessão e com o recurso configurado (senão 404):
  - **`POST /api/instagram/deauthorize`:** apaga a linha cujo `igUserId` ou `igAppUserId` seja igual a `userId` e responde 200 `{ ok: true }`.
  - **`POST /api/instagram/data-deletion`:** apaga do mesmo jeito e responde `{ url: '${publicUrl}/api/instagram/data-deletion/status?code=<c>', confirmation_code: c }`.
  - **`GET /api/instagram/data-deletion/status?code=`:**
    - `code` precisa casar com `/^[a-f0-9]{16}$/`, senão 400;
    - responde `text/html; charset=utf-8` com "Os dados da conexão com o Instagram foram removidos do Kraken." e o código.
  - O plugin registra o próprio parser de `application/x-www-form-urlencoded` (`parseAs: 'string'`, com `URLSearchParams`), restrito ao plugin.
  - `signed_request` inválido ou ausente: 400 `{ error: 'invalid_signature' }`.

- [ ] **Step 1: Write the failing tests:**
  - helper de teste `sign(payload, secret)`, montando o formato da Meta;
  - `parseSignedRequest accepts a valid one and rejects a forged one`;
  - `deauthorize removes the connection by either id`: um teste para `'999'` e outro para `'111'`;
  - `data deletion removes and answers url + confirmation_code`: a `url` começa por `https://ads.example.com/api/instagram/data-deletion/status?code=`;
  - `status page is html and validates the code`: `code=<script>` dá 400;
  - `forged signature is refused and deletes nothing`.
- [ ] **Step 2:** `pnpm --filter @kraken/api exec vitest run test/instagram-meta-callbacks.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implementar. A assinatura é comparada com `timingSafeEqual`.
- [ ] **Step 4:** Rodar o teste e depois `test/csrf.test.ts`. Expected: PASS. Os POSTs da Meta chegam sem `Origin`, então passam pelo guard.
- [ ] **Step 5:** `git commit -m "feat(api): Meta deauthorize and data deletion callbacks"`.

### Task 7: Renovação automática do token

**Files:**
- Create: `apps/api/src/instagram/upkeep.ts`
- Modify: `apps/api/src/server.ts`
- Test: `apps/api/test/instagram-upkeep.test.ts`

**Interfaces:**
- Consumes: `refreshLongLived`, `MetaError`, `sealToken`/`openToken`, `instagramConnections`.
- Produces:
  ```ts
  export interface UpkeepResult { refreshed: number; reconnect: number; retry: number; skipped: number }
  export function runInstagramUpkeep(db: Db, cfg: InstagramConfig, f: Fetch, now?: Date): Promise<UpkeepResult>;
  export function startInstagramUpkeep(log: FastifyBaseLogger, db: Db, cfg: InstagramConfig, f: Fetch): () => void; // roda já e depois a cada 1h; devolve stop()
  ```
- Algoritmo, por linha com `status = 'connected'` e `nextCheckAt <= now`:
  1. **Reservar** com `UPDATE … SET next_check_at = now + 15min WHERE partner_id = ? AND next_check_at <= now AND status = 'connected' RETURNING *`. Sem linha devolvida, outra instância já pegou, e a linha é pulada. Isso substitui o advisory lock.
  2. **Vencido** (`tokenExpiresAt <= now`): `needs_reconnect`, com `lastError 'A conexão expirou. Reconecte o Instagram.'`. Conta como `reconnect`.
  3. **Fora da janela** (`expiresAt - now > 14d` ou `now - tokenRefreshedAt < 24h`): `nextCheckAt = now + 12h`. Conta como `skipped`.
  4. **Na janela, `refreshLongLived`:**
     - sucesso: grava o token novo selado, `tokenExpiresAt = now + expiresIn`, `tokenRefreshedAt = now`, `lastError = null`, `nextCheckAt = now + 12h`. Conta como `refreshed`;
     - `MetaError terminal`: `needs_reconnect`, com `lastError 'O Instagram recusou a conexão. Reconecte a conta.'`. Conta como `reconnect`;
     - qualquer outro erro: `nextCheckAt = now + 1h`, sem alterar mais nada. Conta como `retry`.
  - O log registra só `{ partnerId, result }`, nunca o erro bruto com URL.
  - Em `server.ts`, depois do `listen`: se `config.instagram`, `const stop = startInstagramUpkeep(app.log, database.db, config.instagram, fetch)`, e `stop()` no desligamento antes de `app.close()`. Os erros de uma passada são registrados e não derrubam o processo.

- [ ] **Step 1: Write the failing tests**, com `now` fixo e linhas inseridas direto no banco:
  - `does nothing before next_check_at`: retorno `skipped 0` e nenhuma chamada à Meta.
  - `outside the 14-day window only reschedules`: `expires = now + 30d` deixa `nextCheckAt = now + 12h` e não chama a Meta.
  - `a token younger than 24h is not refreshed`.
  - `refreshes inside the window`:
    - `expires = now + 10d` e `refreshedAt = now - 50d`;
    - depois da passada, `openToken` dá o token novo e `tokenExpiresAt = now + 5184000s`.
  - `expired token asks for reconnect without calling Meta`.
  - `terminal error asks for reconnect`: 400 com código 190 resulta em `status 'needs_reconnect'` e `lastError` preenchido.
  - `transient error retries in an hour and keeps the token`: 500 resulta em `nextCheckAt = now + 1h`, `status 'connected'` e o mesmo `tokenCiphertext`.
  - `needs_reconnect rows are left alone`.
  - `two concurrent runs refresh once`: `Promise.all` de duas chamadas resulta em uma única chamada de refresh no `fakeFetch`.
- [ ] **Step 2:** `pnpm --filter @kraken/api exec vitest run test/instagram-upkeep.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implementar `upkeep.ts` e ligar em `server.ts`.
- [ ] **Step 4:** Rodar o teste e depois `pnpm --filter @kraken/api typecheck`. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(api): keep Instagram tokens renewed in the background"`.

### Task 8: Painel Instagram em Configurações

**Files:**
- Create: `apps/web/src/pages/partner/InstagramPanel.tsx`
- Modify: `apps/web/src/pages/partner/Settings.tsx` (renderiza `<InstagramPanel />`)
- Modify: `apps/web/src/messages.ts` (códigos novos)
- Test: `apps/web/test/instagram.test.tsx`

**Interfaces:**
- Consumes: `GET /api/partner/instagram`, `POST /api/partner/instagram/disconnect`, link para `/api/partner/instagram/connect` (Task 5).
- Produces: `export function InstagramPanel(): JSX.Element | null`.
- Textos:
  - **Painel:** título "Instagram".
  - **Plano sem o recurso:** "Disponível em planos com Instagram Stories. Fale com a Kraken."
  - **Não conectado:** "Publique Stories dos seus assinantes no Instagram da marca." e o link-botão **Conectar Instagram**.
  - **Conectado:**
    - `@username`;
    - tipo da conta: "Conta comercial" para `BUSINESS`, "Conta de criador" para `MEDIA_CREATOR`;
    - "Conectado em dd/mm/aaaa";
    - "Renovação automática até dd/mm/aaaa";
    - botão **Desconectar**, que pede confirmação com "Desconectar o Instagram? Você pode remover o app do Kraken também nas configurações do Instagram.".
  - **`needs_reconnect`:** `Notice` de erro com `lastError` e o link **Reconectar**.
  - **Com o recurso fora do plano e a conta conectada:** o aviso do plano e só **Desconectar**.
  - **Avisos da query:**
    - `ok`: "Instagram conectado.";
    - `cancelado`: "Conexão cancelada.";
    - `erro`: a mensagem de `messages.ts` para o `motivo`.

    A query é limpa com `history.replaceState`.
- Mensagens novas em `messages.ts`:
  - `estado_invalido`: "A conexão expirou ou já foi usada. Tente de novo."
  - `permissao_publicacao`: "É preciso permitir a publicação de conteúdo."
  - `conta_nao_profissional`: "Use uma conta profissional (comercial ou de criador)."
  - `ja_conectada`: "Esta conta já está conectada a outro parceiro."
  - `plano_sem_instagram`: "Seu plano não inclui Instagram Stories."
  - `falha_meta`: "O Instagram não respondeu. Tente de novo em alguns minutos."
- Com `reason = 'nao_configurado'`, o componente devolve `null`.
- Formatar datas com `formatDate(iso)`, de `apps/web/src/format.ts`.

- [ ] **Step 1: Write the failing tests**, com `mockApi` e `renderAt('/parceiro/configuracoes')`, mockando também `GET /api/partner`:
  - `hidden when not configured`: o heading "Instagram" não aparece.
  - `plan without the feature`: aparece o texto do plano e não aparece "Conectar Instagram".
  - `connect link`: o link "Conectar Instagram" tem `href` igual a `/api/partner/instagram/connect`.
  - `connected`: aparecem `@ironberg`, "Conta comercial" e "Renovação automática até".
  - Desconectar, com `window.confirm` mockado para `true`, chama o POST e volta ao estado não conectado.
  - `needs reconnect`: aparecem o `lastError` e o link "Reconectar".
  - `oauth return messages`:
    - `renderAt('/parceiro/configuracoes?instagram=ok')` mostra "Instagram conectado.";
    - `?instagram=erro&motivo=ja_conectada` mostra "Esta conta já está conectada a outro parceiro.".
- [ ] **Step 2:** `pnpm --filter @kraken/web exec vitest run test/instagram.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implementar com os componentes de `ui.tsx` (`Panel`, `Notice`), no estilo de `Settings.tsx`.
- [ ] **Step 4:** Rodar o teste e depois `pnpm --filter @kraken/web test`. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(web): connect Instagram from the partner settings"`.

### Task 9: Documentação de implantação e verificação final

**Files:**
- Modify: `docs/DEPLOY.md`

- [ ] **Step 1:** Adicionar a seção "Instagram (Stories)" ao `DEPLOY.md`, com:
  - o pré-requisito de HTTPS num domínio próprio;
  - criar o app na Meta e adicionar o produto Instagram com o Business Login;
  - cadastrar a redirect URI `${PUBLIC_URL}/api/partner/instagram/callback`;
  - cadastrar o callback de desautorização `${PUBLIC_URL}/api/instagram/deauthorize`;
  - cadastrar o callback de exclusão de dados `${PUBLIC_URL}/api/instagram/data-deletion`;
  - cadastrar testers enquanto não houver App Review (Advanced Access para contas de terceiros);
  - as quatro variáveis, com o ID e o segredo **do app do Instagram**;
  - gerar a chave com `openssl rand -base64 32`, e o aviso de que trocar a chave invalida as conexões existentes (os parceiros reconectam);
  - ligar "Inclui Instagram Stories" no plano Kraken do parceiro.
- [ ] **Step 2:** Rodar a verificação completa da raiz: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`. Expected: tudo verde.
- [ ] **Step 3:** `git commit -m "docs: Instagram connection setup"`.
- [ ] **Step 4:** A verificação real com a Meta (conectar uma conta tester no ambiente em HTTPS) depende do dono. Registrar como pendência no resumo final.
