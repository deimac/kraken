# Modo YouTube — relatório de viabilidade (Etapa 7)

Prova de conceito: a TV do parceiro toca as playlists do YouTube do próprio estabelecimento e, a cada N vídeos, entra
um intervalo com os anúncios dos assinantes Kraken. Fica separada do player publicitário: com o modo desligado,
ou sem playlists, a TV funciona exatamente como antes.

## Como funciona

- **Painel**:
  - Em Configurações → Modo YouTube, o parceiro aceita o termo uma vez e define o intervalo ("a cada N vídeos") e
    quantos anúncios entram por intervalo. Também monta a lista de playlists em ordem, colando o endereço do YouTube
    com `list=`.
  - Em Conta da TV → TVs conectadas, liga o **Modo YouTube** em cada TV que deve tocar as playlists. As outras TVs
    continuam só com anúncios.
  - A escolha fica na sessão da TV: se a TV for desconectada e entrar de novo, ela volta só com anúncios e é preciso
    ligar outra vez.
- **TV**: o player oficial do YouTube (IFrame Player API) ocupa a tela toda. Quando um vídeo termina e a conta chega
  a N, o player do YouTube é **destruído** e o intervalo usa a mesma rotação, o mesmo proof-of-play e o mesmo
  decodificador dos anúncios de hoje. Depois do intervalo, o YouTube volta no vídeo seguinte.
- **Playlists**: tocam em ordem; ao fim de uma, entra a próxima e, depois da última, a primeira de novo. O que vem a
  seguir é decidido pelo nosso player, então a tela de "vídeos relacionados" do YouTube nunca aparece.
- **Falhas**:
  - Vídeo removido ou com embed bloqueado pelo dono (erros 100/101/150): é pulado.
  - Vídeo ou playlist que não começa em 20 s: é pulado.
  - Nenhuma playlist toca: a TV fica só com anúncios por 5 minutos e tenta de novo.
  - Tudo vai para Conta da TV → Diagnóstico.
- **Som**: o YouTube começa mudo, que é exigência de autoplay das TVs. Depois segue o botão de som da TV, o mesmo dos
  anúncios. O áudio do YouTube nunca toca durante o anúncio, porque o player é destruído antes.

Código:
- `apps/player/src/youtube.ts`: o player do YouTube.
- `apps/player/src/player.ts`: alternância entre blocos e intervalos.
- `apps/api/src/partners/partner-routes.ts`: configuração e playlists.
- `apps/api/src/player/routes.ts`: bloco `youtube` do manifest.
- `apps/web/src/pages/partner/YoutubePanel.tsx`: tela do painel.

## O que não fazemos, e por quê

- **Não bloqueamos, ocultamos nem substituímos anúncios do YouTube** (spec §2.2). Ferramentas como Piped e Invidious
  tiram os anúncios extraindo os vídeos por fora do player oficial: isso viola os Termos do YouTube e quebra com
  frequência. Ficaram descartadas.
- **Sem anúncio sobreposto ao vídeo** (faixa, banner, L): as políticas da API proíbem cobrir o player.
- **Sem áudio do YouTube por baixo do anúncio**: exigiria esconder o player tocando.

## Conta e YouTube Premium

O YouTube da TV é o do navegador da própria TV. O parceiro abre youtube.com uma vez no Silk e entra na conta **dele**.
Com Premium, o player oficial não mostra anúncios do YouTube; sem Premium, mostra normalmente. O Kraken não fornece
contas.

O termo aceito no painel registra que a conta e a licença de música ambiente (ECAD) são do estabelecimento. Os termos
do Premium são de uso pessoal e não comercial: o risco é do parceiro, e o Kraken não deve vender o modo como "YouTube
sem anúncios".

## A validar na TV real (Fire TV Silk)

Passos do `docs/FIRE-TV.md`, com uma playlist pública e o modo ligado na TV de teste (intervalo a cada 1 vídeo para
testar rápido).

| # | Pergunta | Resultado |
|---|---|---|
| 1 | O autoplay mudo do iframe funciona no Silk sem tocar na tela? | _a preencher_ |
| 2 | A sessão Premium feita em youtube.com vale dentro do iframe no domínio do Kraken (cookies de terceiros)? | _a preencher_ |
| 3 | A troca iframe → anúncio em vídeo (MSE) e anúncio → iframe acontece sem tela preta travada (decodificador único)? | _a preencher_ |
| 4 | Memória e estabilidade após 8 h alternando (recriar o iframe a cada bloco) | _a preencher_ |
| 5 | Em playlists típicas de academia, quantos vídeos têm embed bloqueado (erros 101/150 no Diagnóstico)? | _a preencher_ |
| 6 | O botão "Ativar som" libera o áudio do YouTube no Silk? | _a preencher_ |

Se o item 2 falhar, o modo continua funcionando, mas com os anúncios do YouTube. Nesse caso é preciso avisar o
parceiro, e o produto perde o principal apelo.

## Riscos em aberto

- **Monetização**: as políticas da API do YouTube restringem vender anúncios em telas cujo conteúdo principal é
  YouTube. Mesmo alternando blocos, é preciso **parecer jurídico antes de cobrar por este modo**.
- **ECAD / execução pública**: responsabilidade do estabelecimento, que a aceita no termo.
- **Dependência do YouTube**: o YouTube pode mudar regras de embed ou de autoplay a qualquer momento.

## Recomendação

Validar a tabela acima no piloto. Para um produto pago e sustentável, a mesma alternância "bloco de conteúdo →
intervalo" deve receber fontes sem esses riscos: a mídia da casa (já existe) e um catálogo de clipes licenciado para
estabelecimentos, como fazem Rockbot e Loop Media. O YouTube fica como opção do parceiro, por conta e risco dele.
