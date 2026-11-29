# Kraken Ads — Implantação

## Onde roda

- VPS Hostinger com Coolify 4.4.6, projeto **kraken** (`mtn26c9lrj2iktvf1pz13dk4`), ambiente **production**.
- Aplicação `kraken` (`dincx9erqdqpi0tqapejhgqs`): repositório `deimac/kraken`, branch `main`, via GitHub App `coolify-xplore`.
- Domínio provisório: `http://kraken.31.97.249.115.sslip.io` (sem HTTPS; o sslip.io exige o IP no nome, `kraken.sslip.io` não resolve). O domínio definitivo, com HTTPS, deve ser configurado antes do piloto — Service Worker e cache offline do player exigem HTTPS.
- Isolamento: nenhum recurso compartilhado com outros projetos do Coolify.

## Configuração da aplicação no Coolify

| Campo | Valor |
|---|---|
| Build Pack | **Dockerfile** (não usar a detecção automática/Railpack) |
| Base Directory | `/` |
| Ports Exposes | `3000` |
| Resource Limits → Maximum Memory Limit | `1g` (formato Docker; `1` sozinho significa 1 byte) |
| Healthcheck → Check Type | HTTP request |
| Healthcheck → Scheme / Host / Port / Path | `http` / **`127.0.0.1`** / `3000` / `/api/health` |
| Healthcheck → Return Code | `200` |

O Host do healthcheck deve ser `127.0.0.1`, não `localhost`: dentro do contêiner, `localhost` resolve primeiro para IPv6 (`::1`) e o `wget` do Alpine não tenta o IPv4.

## Publicar

Merge/push na `main` dispara build e deploy automáticos. O CI (`.github/workflows/ci.yml`: lint, typecheck, testes, build e smoke test da imagem) deve estar verde antes do merge.

## Banco de dados

- Postgres 18 `kraken-db` (`7lymsttm2meffka7lits7sqs`) no projeto `kraken`, sem acesso público, limite 512 MB.
- Migrações (`apps/api/drizzle/`) são aplicadas automaticamente no start da aplicação.
- `0006_advertisers_details` só adiciona colunas (tipo de pessoa, CPF/CNPJ, endereço, arquivamento) e um índice único de documento por parceiro; anunciantes antigos ficam sem documento até serem editados.
- `0007_plans_limits` só adiciona colunas aos planos (vídeos, imagens, duração máxima, preço, período); planos existentes recebem 1 vídeo, 1 imagem, 30 s, preço 0 ("Sob consulta") e período mensal.
- `0008_subscriptions` + `0009_drop_current_media` transformam campanhas em assinaturas com peças: `approved` → `active`; rascunho/aguardando/correção → `paused`; a mídia atual de cada campanha vira peça aprovada e as anteriores ficam como removidas (histórico); depois remove a coluna `campaigns.current_media_id`. **Conferir o backup do dia do `kraken-db` antes do deploy.** Reverter para um deploy anterior a essa migração não funciona (o código antigo usa a coluna removida): corrigir para frente.
- `0010_tv_last_seen` adiciona `partners.tv_last_seen_at` (atualizado quando a TV busca a lista de anúncios, no máximo 1×/min); a tela Início mostra TV online (contato há menos de 10 min) ou offline.

## Mídia

- Volume `kraken-media` montado em `/data/media` (Persistent Storage da aplicação). Contém os arquivos enviados (`<partnerId>/<mediaId>.<ext>`, `institutional/...`) e `tmp/` para uploads em andamento.
- Formatos aceitos: JPEG, PNG, WebP; MP4 com H.264 e áudio AAC (ou sem áudio).
- Proteção do disco (compartilhado com o Postgres): uploads são recusados (507 `storage_full`) se o espaço livre ficaria abaixo de `MIN_FREE_DISK_MB`; cada usuário pode enviar até `UPLOADS_PER_HOUR` arquivos por hora.
- Backup do volume: pendente (definir junto com o destino externo de backups antes do piloto).

## Variáveis de ambiente

| Variável | Valor | Observação |
|---|---|---|
| `PORT` / `HOST` | 3000 / `0.0.0.0` | definidos na imagem |
| `WEB_DIR` / `PLAYER_DIR` | `/app/web` / `/app/player` | definidos na imagem |
| `DATABASE_URL` | URL **interna** do `kraken-db` | segredo; só runtime (desmarcar "Build Variable") |
| `COOKIE_SECURE` | `false` | cookies são `Secure` por padrão; `false` só enquanto não houver HTTPS |
| `ADMIN_EMAIL` | e-mail do admin | usado só se o admin ainda não existir |
| `ADMIN_PASSWORD` | 12+ caracteres | cria o admin se ele não existir; nunca altera a senha de um admin existente; recomendado remover depois (fica em texto puro no Coolify); com `$`, marcar "Is Literal?" |
| `ADMIN_RESET_PASSWORD` | `true` para redefinir | troca a senha do admin de `ADMIN_EMAIL` para `ADMIN_PASSWORD` a cada início e encerra as sessões dele; remover depois de entrar |
| `MEDIA_DIR` | `/data/media` | definido na imagem; deve coincidir com o volume |
| `MAX_IMAGE_MB` / `MAX_VIDEO_MB` | 10 / 200 | opcionais |
| `MIN_FREE_DISK_MB` | 2048 | opcional; reserva de disco livre |
| `UPLOADS_PER_HOUR` | 30 | opcional; por usuário |
| `LOG_LEVEL` | `info` | opcional |
| `APP_VERSION` | — | opcional; senão `SOURCE_COMMIT` (injetado pelo Coolify) ou `dev` |
| `PUBLIC_URL` | `https://<domínio do Kraken>` | endereço dos links nos e-mails e do Instagram; obrigatório para os dois |
| `SMTP_HOST` / `SMTP_PORT` | servidor de envio / 587 | liga o envio de e-mail (ver "E-mail" abaixo); 465 usa TLS direto, os outros STARTTLS (`SMTP_SECURE=true` força TLS direto) |
| `SMTP_USER` / `SMTP_PASSWORD` | conta de envio | segredo; só runtime; os dois juntos |
| `MAIL_FROM` | `Kraken Ads <nao-responda@<domínio>>` | remetente; obrigatório com `SMTP_HOST` |
| `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET` | do app **do Instagram** na Meta | segredo; só runtime |
| `INSTAGRAM_TOKEN_KEY` | `openssl rand -base64 32` | segredo; criptografa os tokens dos parceiros |
| `MAIL_LOG` | `true` só em desenvolvimento | em vez de enviar, escreve os e-mails (com os links) no log |

Variáveis novas no Coolify vêm marcadas como "Build Variable"; desmarque nas que contêm segredos.

## E-mail

A API envia e-mails para recuperação de senha ("Esqueci minha senha" na tela de entrada) e para avisar que a senha foi alterada. Sem `SMTP_HOST`, a recuperação fica desligada e a tela avisa o usuário para falar com o suporte. O admin continua podendo usar `ADMIN_RESET_PASSWORD`.

1. Defina `PUBLIC_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` e `MAIL_FROM`. Com só parte delas, a API não sobe e o log diz qual falta.
2. No DNS do domínio, publique **SPF**, **DKIM** e **DMARC** do serviço de envio. Sem eles, Gmail e Outlook mandam para o spam ou recusam.
3. Reinicie e confira no log `outgoing e-mail` com `mail: "smtp"`. Teste pedindo uma senha nova para a sua conta. Falhas de envio aparecem no log como `e-mail not sent`.

O link vale por 1 hora, só funciona uma vez e só o último pedido vale. Um novo link para a mesma conta sai no máximo a cada 2 minutos. A resposta é a mesma para e-mails cadastrados e não cadastrados. Ao trocar a senha, todas as sessões da conta são encerradas. Contas de TV não recebem e-mail.

## Instagram (Stories)

Os parceiros cujo plano Kraken inclui Instagram Stories conectam o Instagram da marca em **Configurações**. Com as três variáveis `INSTAGRAM_*` ausentes, o recurso fica desligado. Com só algumas definidas, ou sem `PUBLIC_URL`, a API não sobe.

1. **HTTPS num domínio próprio** é pré-requisito: a Meta só redireciona para endereços cadastrados em HTTPS.
2. Em [developers.facebook.com](https://developers.facebook.com), crie um app (tipo Business) e adicione o produto **Instagram**. Em "API setup with Instagram business login", configure o **Business login**:
   - redirect URI de OAuth: `${PUBLIC_URL}/api/partner/instagram/callback`;
   - callback de desautorização: `${PUBLIC_URL}/api/instagram/deauthorize`;
   - callback de exclusão de dados: `${PUBLIC_URL}/api/instagram/data-deletion`.
3. Copie o **Instagram App ID** e o **Instagram App Secret**, que são diferentes do ID do app do Facebook, para `INSTAGRAM_APP_ID` e `INSTAGRAM_APP_SECRET`.
4. Gere a chave com `openssl rand -base64 32` e guarde em `INSTAGRAM_TOKEN_KEY`. Trocar a chave invalida as conexões existentes, e os parceiros precisam reconectar.
5. **Antes do App Review**, só funcionam as contas do Instagram cadastradas como testers no app (Roles do app → Instagram testers, com o convite aceito no Instagram). Para atender contas de qualquer parceiro, peça **Advanced Access** para `instagram_business_basic` e `instagram_business_content_publish` no App Review. A Meta pede verificação da empresa e um vídeo do fluxo.
6. No admin, ligue **Inclui Instagram Stories** no plano Kraken do parceiro.

Os tokens duram cerca de 60 dias. A API renova sozinha quando faltam 14 dias ou menos, numa checagem a cada hora. Se a Meta recusar o token (revogado ou vencido), o parceiro vê "Reconectar" em Configurações.

## Player

- Endereço na TV: `/player/`; a TV entra com o **código de acesso** gerado pelo parceiro em **Conta da TV** (link `/player/#CÓDIGO`, sem usuário nem senha; só o hash do código fica no banco, migração `0011_tv_code`). O código vale 24 h (`0012_tv_code_expiry`); gerar um novo invalida o anterior, mas não desconecta as TVs já conectadas — para isso, **Desconectar todas as TVs**. O login `tv@<slug>` + senha continua na API, sem tela no momento. **Acesso direto** (`partners.player_open`, migração `0013_player_open`, desligado por padrão): com ele ligado a TV entra só abrindo `/player/<slug>` (ou `/player/`, se só um parceiro estiver com ele ligado); qualquer pessoa com o endereço consegue, então é para testes/instalação.
- A TV busca a lista de anúncios no intervalo escolhido pelo parceiro em **Conta da TV** (15 s, 30 s, 1 min ou 5 min — padrão 5 min, migração `0014_refresh_seconds`; `/api/player/manifest`) e renova a própria sessão automaticamente.
- Guia de teste no aparelho: `docs/FIRE-TV.md`.
- Inserções: a TV registra cada anúncio exibido até o fim e envia em lotes a cada 30 s (`POST /api/player/plays`); reenvios não duplicam. Eventos pendentes ficam guardados no navegador da TV até serem aceitos.
- Relatórios em **Relatórios** no painel (admin, parceiro, anunciante), por campanha e por dia no horário de Brasília, com CSV.

## Verificar

- `GET /api/health` → `{"status":"ok","version":"<commit>"}`.
- `GET /player/` → página "Kraken Ads Player".
- Logs: Coolify → kraken → Logs (JSON, segredos redigidos).

## Reverter

Coolify → kraken → Deployments → escolher o deploy anterior → **Redeploy**; ou `git revert` na `main`.

Migrações não são desfeitas automaticamente: voltar para um deploy anterior a uma migração deixa o código antigo diante do banco novo. Em especial, deploys anteriores à `0005_kraken_plans` (renomeação Midora → Kraken Ads) consultam `midora_plans`/`midora_plan_id` e quebram as telas de parceiros e planos; nesse caso, corrigir para frente em vez de reverter.

## Backups e recuperação

- `kraken-db`: backup diário às 03:00 (Brasília, cron `0 6 * * *`), 7 cópias, armazenadas na VPS. Destino externo: pendente.
- Restaurar: Coolify → `kraken-db` → Backups → escolher o backup → **Restore**; depois Redeploy da aplicação.
- Mídia (Etapa 2): procedimento será adicionado.

## Problemas conhecidos

- Deploy falha com `ADMIN_PASSWORD must have at least 12 characters`: senha curta (ou `$` interpretado pelo Coolify). O Coolify mantém a versão anterior no ar.
- Deploy falha com `DATABASE_URL is required`: variável ausente ou com nome errado.
