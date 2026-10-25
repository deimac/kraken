# Kraken Ads — Stories no Instagram, fase 1: conectar o Instagram do parceiro

Data: 2026-10-25. Primeira fase da feature "Stories no Instagram". Esta fase entrega só a **conexão**: o parceiro liga a conta do Instagram da marca ao Kraken, e o Kraken mantém essa conexão viva. Ainda não há publicação.

## 1. Por que

Os parceiros vão oferecer aos assinantes (anunciantes) anúncios em Stories no Instagram da marca. O fluxo completo é este:
- O assinante contrata um plano com Stories.
- O Kraken agenda os posts automaticamente nos horários que o parceiro definiu e publica marcando o @ do assinante.

Nada disso funciona sem uma conexão confiável com a conta do parceiro. Por isso a conexão vem primeiro. É também o que a Meta precisa ver funcionando para aprovar o app do Kraken.

## 2. Contexto da feature inteira (decidido pelo dono, para orientar esta fase)

| # | Decisão |
|---|---|
| F1 | O Kraken faz tudo sozinho. Não chama o Xplore360 nem incorpora código de terceiros. Xplore360, Social-Scheduler, Postiz e social-mcp serviram só de referência. |
| F2 | A conta conectada é o Instagram **da marca do parceiro**. O Story publicado marca o @ do assinante. Não há link clicável. |
| F3 | As contas dos parceiros já são profissionais. Só usa o recurso o parceiro que estiver apto. |
| F4 | O agendamento é do Kraken: na hora marcada, o Kraken publica. O assinante não escolhe dia. O parceiro define os horários, e o Kraken encaixa os posts de cada assinante durante a semana. |
| F5 | O volume da API, de cerca de 100 publicações por dia por conta, é aceitável. |
| F6 | O recurso entra nos planos. **Na conexão, quem decide é o plano Kraken do parceiro:** só aparece para parceiros cujo plano Kraken inclua Instagram Stories. A quantidade de Stories por assinante, nos planos do parceiro, fica para a fase 2. |

Fases seguintes, que não entram aqui:
- **Fase 2:** mídia de Story (upload, aprovação, conversão para 9:16) e quantidade de Stories no plano.
- **Fase 3:** horários do parceiro, distribuição automática e publicação.

## 3. Objetivos, não-objetivos e anti-objetivos

**Objetivos**
- O parceiro conecta, vê, reconecta e desconecta o Instagram da marca na tela Configurações.
- O token fica criptografado e é renovado sozinho antes de vencer.
- O parceiro vê claramente quando a conexão precisa de atenção.
- Os endpoints que a Meta exige para o App Review existem: desautorização e exclusão de dados.

**Não-objetivos**
- Publicar qualquer coisa.
- Métricas.
- Mensagens e comentários.
- Conectar Página do Facebook.
- Mais de uma conta por parceiro.

**Anti-objetivos.** A fase falhou, mesmo funcionando, se:
- o token aparece em log, em resposta da API ou no banco sem criptografia;
- a conexão morre em silêncio (o token vence sem ninguém ver);
- o fluxo muda algo do que já existe (TV, assinaturas, mídias).

## 4. Restrições

- **HTTPS:** o Kraken precisa estar em HTTPS num domínio próprio. Hoje ele está em sslip.io sem HTTPS (`docs/DEPLOY.md`). A Meta só redireciona para URIs cadastradas, e na prática exige HTTPS. Este é um pré-requisito de implantação, não de código.
- **Login:** é usada a **API do Instagram com login do Instagram** (Business Login). Não é preciso Página do Facebook.
- **Permissões pedidas:** `instagram_business_basic` e `instagram_business_content_publish`. A de publicação já é pedida agora para que o parceiro não precise reconectar na fase 3.
- **App Review:** para atender contas de terceiros, o app precisa de Advanced Access. Enquanto não houver aprovação, só funcionam as contas cadastradas como testers no painel da Meta. Isso é aceito.
- **Ciclo do token:**
  - O código de autorização vale 1h, é de uso único e vem com `#_` no final, que deve ser removido.
  - O token curto é trocado pelo longo (cerca de 60 dias).
  - O token longo só pode ser renovado com pelo menos 24h de idade e enquanto não venceu. Depois de vencido, só reconectando.
- **Stack:** segue a do Kraken (Fastify, Drizzle, Postgres, React). Sem dependência nova: `fetch` e `node:crypto` bastam.

## 5. Como funciona

### 5.1 Configuração (variáveis de ambiente)

| Variável | Uso |
|---|---|
| `PUBLIC_URL` | URL pública do Kraken, ex.: `https://ads.krakenapp.com.br`. Forma a redirect URI `${PUBLIC_URL}/api/partner/instagram/callback`. |
| `INSTAGRAM_APP_ID` | ID do app **do Instagram** (diferente do ID do app do Facebook). |
| `INSTAGRAM_APP_SECRET` | Segredo do app do Instagram. |
| `INSTAGRAM_TOKEN_KEY` | Chave de 32 bytes em base64 para AES-256-GCM. |

As quatro definidas ligam o recurso. Nenhuma definida o desliga: a tela mostra "Integração com Instagram não configurada". Algumas definidas e outras não é erro de inicialização, para evitar meia configuração em produção. Tudo isso é lido em `config.ts`.

Decisões de quem escreveu o design, revisáveis:
- O erro de configuração parcial é lançado em `loadConfig`, e só ali. `buildApp` recebe a configuração já pronta.
- `INSTAGRAM_TOKEN_KEY` precisa decodificar para exatamente 32 bytes. Caso contrário, também é erro de inicialização.

### 5.2a Plano Kraken: o recurso Instagram Stories

- A tabela `kraken_plans` ganha a coluna `instagram_stories boolean not null default false`. Os planos existentes ficam sem o recurso.
- O admin liga e desliga o recurso em **Planos Kraken** (`apps/web/src/pages/admin/KrakenPlans.tsx`): um campo novo em `Fields` de `apps/api/src/kraken-plans/routes.ts` e uma caixa "Inclui Instagram Stories" no formulário.
- **O parceiro está habilitado** quando o recurso está configurado (5.1) **e** `partners.kraken_plan_id` aponta para um plano com `instagram_stories = true`. Parceiro sem plano Kraken não está habilitado.
- `GET /api/partner/instagram` passa a devolver `available: false` com `reason`:
  - `nao_configurado` quando faltam as variáveis;
  - `plano` quando o plano não inclui o recurso.
- Na tela:
  - com `reason = plano`, o painel Instagram mostra "Disponível em planos com Instagram Stories. Fale com a Kraken.";
  - com `reason = nao_configurado`, o painel não aparece.
- `connect` e `callback` recusam parceiro não habilitado: 403 `plano_sem_instagram`. O callback refaz a checagem, porque o plano pode mudar no meio do login.
- **Se o plano perder o recurso com a conta já conectada**, é decisão de quem escreveu o design, revisável:
  - a conexão é mantida e continua sendo renovada, para não exigir reconexão se o plano voltar;
  - a tela mostra o aviso do plano e deixa só **Desconectar**;
  - a fase 3 só publica para parceiros habilitados.

### 5.2 Dados — migração nova `instagram_connections`

Uma linha por parceiro:

| Coluna | Observação |
|---|---|
| `partner_id` | PK, FK `partners`, `on delete cascade` |
| `ig_user_id` | único: a mesma conta não pode ser ligada a dois parceiros |
| `username` | |
| `account_type` | `BUSINESS` ou `MEDIA_CREATOR`, como vier da API |
| `token_ciphertext` | envelope `v1:<iv>:<tag>:<dados>` em base64 |
| `token_expires_at` | |
| `token_refreshed_at` | data de emissão do token atual, usada na regra das 24h |
| `status` | `connected` ou `needs_reconnect` |
| `last_error` | texto para o parceiro, sem detalhe técnico nem token |
| `next_check_at` | controla a frequência da manutenção |
| `connected_by_user_id` | FK `users` |
| `connected_at` | |
| timestamps | padrão do projeto |

Desconectar **apaga a linha**: o token não deve ficar guardado sem uso.

### 5.3 Conexão (OAuth)

Rotas só para `partner_user`:

- **`GET /api/partner/instagram`** devolve `{ available, connection }`. `connection` é `null` ou `{ username, accountType, status, expiresAt, lastError, connectedAt }`. O token nunca sai da API.
- **`GET /api/partner/instagram/connect`**:
  - gera um `state` aleatório de 32 bytes;
  - grava esse valor no cookie httpOnly `kraken_ig_state` (sameSite lax, 10 min, path `/api/partner/instagram`, `secure` seguindo o `COOKIE_SECURE` já existente);
  - responde 302 para `https://www.instagram.com/oauth/authorize` com `client_id`, `redirect_uri`, `response_type=code`, as duas permissões e `state`.
- **`GET /api/partner/instagram/callback`**:
  1. Exige sessão de `partner_user`, que funciona porque o cookie é sameSite lax.
  2. Confere o `state` com o cookie, em tempo constante, e apaga o cookie.
  3. Se vier `error=access_denied`, volta para `/parceiro/configuracoes?instagram=cancelado`.
  4. Troca o código pelo token curto: POST `api.instagram.com/oauth/access_token`.
  5. Se `permissions` não incluir `instagram_business_content_publish`, recusa com a mensagem "É preciso permitir publicação de conteúdo".
  6. Troca o token curto pelo longo: GET `graph.instagram.com/access_token?grant_type=ig_exchange_token`.
  7. Busca `/me?fields=user_id,username,account_type`. Se `account_type` não for `BUSINESS` nem `MEDIA_CREATOR`, recusa com `conta_nao_profissional`.
  8. Grava a conexão (upsert pelo `partner_id`). Se o parceiro reconectar com outra conta, a nova substitui a antiga. Se o `ig_user_id` já pertence a outro parceiro, recusa com `ja_conectada` e o token recebido é descartado sem ser gravado. Em toda recusa, nada é gravado.
  9. Redireciona para `/parceiro/configuracoes?instagram=ok`, ou `?instagram=erro&motivo=<código>` em caso de falha. Os códigos são estáveis, e a tela traduz cada um.
- **`POST /api/partner/instagram/disconnect`**: apaga a conexão. Nada é chamado na Meta, porque o login do Instagram não tem endpoint de revogação. A tela avisa que o parceiro pode remover o app do Kraken nas configurações do Instagram.

Sem sessão de `partner_user`, as rotas respondem 401/403 em JSON, como as demais. O botão só aparece para quem está logado.

Todas as chamadas à Meta ficam num único módulo (`apps/api/src/instagram/graph.ts`), com `fetch` injetável para os testes. A versão da Graph API fica numa constante só.

### 5.4 Manutenção do token

Uma rotina dentro da API, iniciada em `server.ts` depois do `listen` e não em `buildApp`, para os testes não a dispararem:
- Roda a cada hora e processa as conexões com status `connected` e `next_check_at <= now`.
- Uma conexão nova ou reconectada nasce com `next_check_at = agora + 12h`.
- Cada passada segue esta ordem:
  1. **Token vencido** (`token_expires_at <= agora`): `needs_reconnect`, com "A conexão expirou. Reconecte o Instagram.". Essa checagem vale em toda passada, inclusive depois de falhas, para o status nunca dizer `connected` com o token morto.
  2. **Fora da janela** (mais de 14 dias para vencer, ou token com menos de 24h): não chama a Meta; só `next_check_at += 12h`.
  3. **Na janela:** **renova** (`refresh_access_token`). Sucesso: grava o token novo, a nova validade, `token_refreshed_at`, `status = connected` e `last_error = null`, com `next_check_at += 12h`.
- **Erro terminal → `needs_reconnect`:** HTTP 400/401/403 cujo corpo traga `OAuthException` com `code` 190 (token inválido, vencido ou revogado; qualquer subcódigo), ou `error_type` de token inválido. Vai para `last_error` uma frase clara, sem detalhe técnico. Não tenta de novo, porque só o parceiro resolve.
- **Qualquer outro erro → tenta de novo em 1h**, sem alterar mais nada: rede, 5xx, limites de taxa (códigos 4, 17, 32, 613) e erros desconhecidos. Não é erro para o parceiro. Dentro da janela de 14 dias isso dá no máximo uma tentativa por hora, o que é aceitável. Se a Meta ficar fora por dias, o passo 1 garante que o vencimento apareça.
- O token antigo só é substituído depois que a Meta devolve um novo.

Esta rotina é o embrião do agendador da fase 3, que vai reaproveitar o mesmo mecanismo de execução periódica.

### 5.5 Callbacks exigidos pela Meta

Rotas públicas, cadastradas no painel do app:
- `POST /api/instagram/deauthorize`
- `POST /api/instagram/data-deletion`

As duas recebem `signed_request`, que é validado por HMAC-SHA256 com `INSTAGRAM_APP_SECRET`. Assinatura inválida: 400.
- **deauthorize:** apaga a conexão do `ig_user_id` informado.
- **data-deletion:** apaga e responde `{ url, confirmation_code }` como a Meta pede. Não há tabela nova:
  - `confirmation_code` é um HMAC curto de `ig_user_id` + data, feito com o segredo do app;
  - `url` é `${PUBLIC_URL}/api/instagram/data-deletion/status?code=<código>`, uma página HTML pública e estática servida pela API, que confirma que os dados da conexão foram removidos.

### 5.6 Tela (parceiro → Configurações)

Novo painel "Instagram" em `apps/web/src/pages/partner/Settings.tsx`, com os componentes de `ui.tsx`:
- **Indisponível:** um aviso neutro.
- **Não conectado:** uma frase explicando o recurso ("Publique Stories dos seus assinantes no Instagram da marca") e o botão **Conectar Instagram**, que é um link comum para `/api/partner/instagram/connect`.
- **Conectado:**
  - `@username`, tipo da conta e "conectado em";
  - "Renovação automática até dd/mm";
  - botão **Desconectar**, com confirmação.
- **Precisa reconectar:** aviso em destaque com `last_error` e o botão **Reconectar**.
- **Retorno do OAuth:** a tela lê `?instagram=ok|cancelado|erro` e mostra o aviso correspondente. Depois limpa a query.

### 5.7 Segurança

- **Token:** AES-256-GCM com IV aleatório por gravação. A chave fica só no ambiente. O valor nunca aparece em log; erros da Meta são registrados sem a URL, porque a URL leva o token na query.
- **Segredo do app:** usado só no servidor.
- **CSRF:** `state` de uso único preso a cookie e à sessão do parceiro. O guard atual já cobre os POSTs internos. Os callbacks da Meta passam por ele porque não trazem `Origin`, e são protegidos pela assinatura.

### 5.8 Testes

Nos padrões do projeto (Vitest e PGlite), com `fetch` falso:
- Fluxo feliz.
- `state` inválido ou ausente.
- Usuário cancelou.
- Permissão de publicação negada.
- Conta já ligada a outro parceiro.
- Desconectar.
- Criptografia: ida e volta, e texto adulterado é rejeitado.
- Manutenção: renova, ainda não precisa, token com menos de 24h, token inválido vira `needs_reconnect`, falha de rede não altera nada.
- `signed_request` válido e inválido.
- Rotas recusadas para `advertiser` e `player`.
- Configuração parcial falha na inicialização.
- Plano: sem plano Kraken e plano sem o recurso dão `available: false, reason: plano`, com `connect`/`callback` respondendo 403. O admin liga e desliga `instagram_stories` no plano Kraken.

Não se espera teste ponta a ponta local: a Meta redireciona para `PUBLIC_URL`, não para localhost. A verificação real é feita no ambiente em HTTPS, com uma conta cadastrada como tester.

### 5.9 Documentação

Nova seção em `docs/DEPLOY.md`:
- Criar o app na Meta.
- Adicionar o produto Instagram e configurar o Business Login.
- Cadastrar a redirect URI e os dois callbacks.
- Cadastrar testers enquanto não houver App Review.
- Definir as quatro variáveis.
- Gerar a chave com `openssl rand -base64 32`.

## 6. Deixado para quem implementa

- O nome exato dos arquivos dentro de `apps/api/src/instagram/`.
- Como evitar duas instâncias rodando a manutenção ao mesmo tempo durante um deploy. Uma boa opção é `pg_try_advisory_lock`.
- O texto final das mensagens de erro.
