# Campanha de rede com feed externo

Data: 25/11/2026

## Para que serve
Um anunciante da rede (o primeiro é a Xplore Viagens) publica o próprio conteúdo num feed. O Kraken lê esse feed e passa o conteúdo nas TVs dos parceiros escolhidos pelo admin, no meio dos anúncios dos assinantes.

O recurso é genérico: o Kraken não sabe nada do sistema de origem. Qualquer fonte que publique o contrato abaixo funciona.

## Campanha de rede (`campaigns.kind = 'network'`)
- **Quem gerencia:** só o admin, em Admin › Rede. Ela não tem parceiro, anunciante nem plano.
- **Configuração:** nome, período, frequência (baixa, média ou alta) e os parceiros escolhidos (`campaign_partners`).
- **Onde passa:** só nas TVs dos parceiros escolhidos. Não depende de `showInstitutional`.
- **Visibilidade:** é transparente para o parceiro. Não aparece nas assinaturas, no painel, nos relatórios nem nas mídias dele, e o gerente não consegue baixar as peças. As inserções são gravadas com o parceiro da TV e só aparecem no relatório do admin, com o tipo "rede".

## Feed (`campaign_feeds`)
- **Configuração:** URL, chave e "aprovar automaticamente" (padrão ligado).
- **Chave:** vai no header `x-feed-key` e nunca volta pela API; o painel mostra só os 4 últimos caracteres. Ela é guardada em texto no banco porque só dá leitura a um catálogo público.
- **Sincronização:** a cada 10 min no processo da API, e também pelo botão "Sincronizar agora". Uma trava na linha do feed (`locked_until`) impede duas execuções juntas, por exemplo durante um deploy.
- **Comparação:** cada peça é comparada por `externalId` + `updatedAt`.
  - **Peça nova ou alterada:** o arquivo é baixado e passa pelas mesmas verificações do upload (`inspectFile`). O vídeo entra na fila de otimização para TV.
  - **Peça que sumiu do feed:** fica como removida, sem apagar a linha, porque as inserções apontam para ela. Se voltar ao feed, é reativada.
  - **Peça que falha** (arquivo fora do ar, tipo errado, grande demais): a versão anterior continua no ar e o motivo vai para `last_error`.
  - **Feed inacessível ou inválido:** nada muda nas peças.
- **Limites:** sem plano. Valem só os limites técnicos do upload (`MAX_IMAGE_MB`, `MAX_VIDEO_MB`, H.264).

## Contrato, versão 1
`GET <url>` com o header `x-feed-key: <chave>` responde JSON:
```
{ version: 1, blocks: [{
    id, updatedAt,
    pieces: [{
      id, updatedAt, type: 'image' | 'video' | 'card',
      url?,          // image e video
      seconds?,      // image e card (padrão: 10 para image, 12 para card); o vídeo usa a própria duração
      card?: { template: 'offer' | 'contact', image: url | null, title, subtitle, lines: string[],
               price: { label, value, installments } | null, badge, qrUrl, footer }
    }]
}] }
```
- **Blocos:** a ordem de `blocks` é a sequência das vezes da campanha. Na vez da campanha, a TV toca um bloco inteiro, peça após peça; na vez seguinte toca o próximo; depois do último, recomeça.
- **Peças:** a ordem de `pieces` é a ordem dentro do bloco.
- **Validação:** campos desconhecidos são ignorados; o validador é `apps/api/src/feeds/contract.ts`.

## Cartão (`media.mediaType = 'card'`)
- **Dados:** ficam em `media.card_data`. A foto (fundo do `offer`, logo do `contact`) é um arquivo próprio no storage, nunca um link externo, para o cache e o modo offline funcionarem. Um cartão sem foto tem `storage_key` nulo.
- **Desenho:** o player monta o cartão em HTML e CSS (`apps/player/src/cards/`), sempre com `textContent`; só os ícones fixos do Kraken entram como SVG. O QR Code é gerado no próprio player.
- **Modelos** (29/11, copiam a TV da loja da Xplore): `offer` (foto, selos no alto à esquerda, canto à direita, painel embaixo à esquerda com linhas destacadas, linha de dados, preço e nota), `property` (o mesmo, com título da seção no alto), `slide` (foto com legenda) e `contact` (logo, contatos com ícone, QR com rótulo). Campos opcionais: `badges`, `corner`, `heading`, `facts`, `meta`, `note`, `contacts`, `qrLabel`; ícone desconhecido é ignorado. Um cartão também é atualizado quando esses dados mudam com a mesma versão.

## Rodízio por bloco
`media.block_key` e `media.position` agrupam e ordenam as peças. No player (`rotation.ts`), a unidade de revezamento dentro de uma campanha é o bloco: o bloco conta como uma vez só na ponderação entre campanhas. Uma peça sem bloco é um bloco de uma peça, então as campanhas antigas não mudam. No modo YouTube, o intervalo não termina no meio de um bloco.
