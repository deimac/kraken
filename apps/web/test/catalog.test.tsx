import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, reply } from './mock-api';
import { partnerUser, renderAt } from './render';

const adv = (o: object = {}) => ({
  id: 'a1', name: 'Loja Fit', personType: 'pj', document: '11222333000181', legalName: 'Loja Fit LTDA', contactName: 'Bia',
  email: 'bia@lojafit.com', phone: null, whatsapp: null, zip: null, street: null, number: null, complement: null,
  district: null, city: 'São Paulo', state: 'SP', notes: null, source: 'self_signup', archivedAt: null, activeCampaigns: 1, ...o,
});

describe('advertisers', () => {
  it('lists with stats and searches on the server', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/advertisers': { advertisers: [adv(), adv({ id: 'a2', name: 'Clínica Vida', activeCampaigns: 0, source: 'manual' })] },
      'GET /api/partner/advertisers?archived=1': { advertisers: [adv({ id: 'a3', name: 'Antiga', archivedAt: '2026-01-01T00:00:00Z' })] },
      'GET /api/partner/advertisers?q=vida': { advertisers: [adv({ id: 'a2', name: 'Clínica Vida', activeCampaigns: 0 })] },
    });
    renderAt('/parceiro/anunciantes');
    expect(await screen.findByText('Loja Fit')).toBeTruthy();
    expect(screen.getAllByText('11.222.333/0001-81', { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getByText('autocadastro')).toBeTruthy();
    expect(screen.getByText('Com assinatura no ar').parentElement!.textContent).toContain('1');
    expect(screen.getByText('Arquivados', { selector: '.stat-label' }).parentElement!.textContent).toContain('1');
    await userEvent.type(screen.getByLabelText('Buscar'), 'vida');
    await waitFor(() => expect(calls.some((c) => c.path === '/api/partner/advertisers?q=vida')).toBe(true));
    await waitFor(() => expect(screen.queryByText('Loja Fit')).toBeNull());
    expect(screen.getByRole('link', { name: /Clínica Vida/ }).getAttribute('href')).toBe('/parceiro/anunciantes/a2');
  });

  it('creates a company with masked inputs sending digits only', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'POST /api/partner/advertisers': (b: unknown) => reply(201, { advertiser: adv({ id: 'a9', ...(b as object) }) }),
      'GET /api/partner/advertisers/a9': { advertiser: adv({ id: 'a9', name: 'Clínica Vida' }), campaigns: [], playsThisMonth: 0 },
    });
    renderAt('/parceiro/anunciantes/novo');
    await userEvent.type(await screen.findByLabelText('Nome fantasia'), 'Clínica Vida');
    await userEvent.type(screen.getByLabelText('CNPJ'), '11222333000181');
    expect((screen.getByLabelText('CNPJ') as HTMLInputElement).value).toBe('11.222.333/0001-81');
    await userEvent.type(screen.getByLabelText('CEP'), '01001000');
    await userEvent.selectOptions(screen.getByLabelText('UF'), 'SP');
    await userEvent.click(screen.getByRole('button', { name: 'Cadastrar anunciante' }));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      name: 'Clínica Vida', personType: 'pj', document: '11222333000181', zip: '01001000', state: 'SP',
    });
    expect(await screen.findByRole('heading', { name: 'Clínica Vida' })).toBeTruthy();
  });

  it('switches to CPF fields for individuals', async () => {
    mockApi({ 'GET /api/auth/me': { user: partnerUser } });
    renderAt('/parceiro/anunciantes/novo');
    await userEvent.selectOptions(await screen.findByLabelText('Tipo'), 'pf');
    expect(screen.getByLabelText('CPF')).toBeTruthy();
    expect(screen.getByLabelText('Nome')).toBeTruthy();
    expect(screen.queryByLabelText('Razão social')).toBeNull();
  });

  it('edits with PATCH, nulling cleared fields', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/advertisers/a1': { advertiser: adv(), campaigns: [], playsThisMonth: 0 },
      'PATCH /api/partner/advertisers/a1': (b: unknown) => ({ advertiser: adv(b as object) }),
    });
    renderAt('/parceiro/anunciantes/a1/editar');
    const contact = await screen.findByLabelText('Pessoa de contato');
    await waitFor(() => expect((contact as HTMLInputElement).value).toBe('Bia'));
    await userEvent.clear(contact);
    await userEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    const body = calls.find((c) => c.method === 'PATCH')!.body as Record<string, unknown>;
    expect(body).toMatchObject({ name: 'Loja Fit', contactName: null, document: '11222333000181', city: 'São Paulo' });
  });

  it('shows detail and archives, and explains why delete failed', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/advertisers/a1': {
        advertiser: adv(), playsThisMonth: 42,
        campaigns: [{ id: 'c1', name: 'Verão', status: 'approved', effectiveStatus: 'active', startsAt: '2026-10-01T03:00:00Z', endsAt: '2026-11-01T03:00:00Z' }],
      },
      'POST /api/partner/advertisers/a1/archive': { advertiser: adv({ archivedAt: '2026-10-12T00:00:00Z' }) },
      'DELETE /api/partner/advertisers/a1': reply(409, { error: 'has_subscriptions' }),
    });
    renderAt('/parceiro/anunciantes/a1');
    expect(await screen.findByRole('heading', { name: 'Loja Fit' })).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Verão/ })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Arquivar' }));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/partner/advertisers/a1/archive')).toBe(true);
    expect(await screen.findByRole('button', { name: 'Desarquivar' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Excluir' }));
    expect(await screen.findByText('Este anunciante tem assinaturas; arquive em vez de excluir.')).toBeTruthy();
  });
});

const plan = (o: object = {}) => ({
  id: 'pl1', name: 'Ouro', description: 'Mais exibições', frequencyLevel: 'high', active: true,
  maxVideos: 2, maxImages: 3, maxVideoSeconds: 30, priceCents: 30000, periodMonths: 1, ...o,
});

describe('ad plans', () => {
  it('shows plan cards with price and limits, and archives', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/plans': { plans: [plan(), plan({ id: 'pl2', name: 'Antigo', active: false })] },
      'POST /api/partner/plans/pl1/archive': { plan: plan({ active: false }) },
    });
    renderAt('/parceiro/planos');
    expect(await screen.findByRole('heading', { name: 'Planos de anúncio' })).toBeTruthy();
    expect(await screen.findByText('Ouro')).toBeTruthy();
    const card = screen.getByRole('heading', { name: 'Ouro' }).closest('article')!;
    expect(card.textContent).toMatch(/R\$\s300,00\/mês/);
    expect(within(card).getByText('2 vídeos de até 30 s')).toBeTruthy();
    expect(within(card).getByText('3 imagens')).toBeTruthy();
    expect(within(card).getByText('Frequência alta')).toBeTruthy();
    expect(screen.queryByText('Antigo')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Arquivar Ouro' }));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/partner/plans/pl1/archive')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: /Arquivados/ }));
    expect(await screen.findByText('Antigo')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reativar Ouro' })).toBeTruthy();
  });

  it('creates a plan with limits and price', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/plans': { plans: [] },
      'POST /api/partner/plans': (b: unknown) => reply(201, { plan: plan({ id: 'pl9', ...(b as object) }) }),
    });
    renderAt('/parceiro/planos');
    await userEvent.click(await screen.findByRole('button', { name: 'Novo plano' }));
    await userEvent.type(screen.getByLabelText('Nome do plano'), 'Prata');
    await userEvent.click(screen.getByLabelText(/Média/));
    await userEvent.clear(screen.getByLabelText('Vídeos'));
    await userEvent.type(screen.getByLabelText('Vídeos'), '2');
    await userEvent.clear(screen.getByLabelText('Imagens'));
    await userEvent.type(screen.getByLabelText('Imagens'), '0');
    await userEvent.type(screen.getByLabelText('Valor (R$)'), '1.250,50');
    const preview = screen.getByRole('complementary', { name: 'Prévia do plano' });
    expect(within(preview).getByRole('heading', { name: 'Prata' })).toBeTruthy();
    expect(within(preview).getByText('Sem imagens')).toBeTruthy();
    expect(within(preview).getByText('Frequência média')).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText('Período'), '3');
    await userEvent.click(screen.getByRole('button', { name: 'Criar plano' }));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      name: 'Prata', frequencyLevel: 'medium', maxVideos: 2, maxImages: 0, maxVideoSeconds: 30, priceCents: 125050, periodMonths: 3,
    });
    expect(await screen.findByText('Prata')).toBeTruthy();
  });

  it('adds benefits, from a suggestion or typed, and shows them in the preview', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/plans': { plans: [plan()] },
      'PATCH /api/partner/plans/pl1': (b: unknown) => ({ plan: plan(b as object) }),
    });
    renderAt('/parceiro/planos');
    await userEvent.click(await screen.findByRole('button', { name: 'Editar Ouro' }));
    await userEvent.click(screen.getByRole('button', { name: 'Anúncios 24/7' }));
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    await userEvent.type(screen.getByLabelText('Novo benefício'), 'Mais de 1.000 alunos vendo seu anúncio{Enter}');
    const preview = screen.getByRole('complementary', { name: 'Prévia do plano' });
    expect(within(preview).getByText('Anúncios 24/7')).toBeTruthy();
    expect(within(preview).getByText('Mais de 1.000 alunos vendo seu anúncio')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Remover benefício Anúncios 24/7' }));
    await userEvent.click(screen.getByRole('button', { name: 'Salvar plano' }));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({ benefits: ['Mais de 1.000 alunos vendo seu anúncio'] });
  });

  it('shows limit errors inside the form without calling the API', async () => {
    const calls = mockApi({ 'GET /api/auth/me': { user: partnerUser }, 'GET /api/partner/plans': { plans: [] } });
    renderAt('/parceiro/planos');
    await userEvent.click(await screen.findByRole('button', { name: 'Novo plano' }));
    await userEvent.type(screen.getByLabelText('Nome do plano'), 'Vazio');
    await userEvent.clear(screen.getByLabelText('Vídeos'));
    await userEvent.type(screen.getByLabelText('Vídeos'), '0');
    await userEvent.clear(screen.getByLabelText('Imagens'));
    await userEvent.type(screen.getByLabelText('Imagens'), '0');
    await userEvent.click(screen.getByRole('button', { name: 'Criar plano' }));
    const form = screen.getByRole('button', { name: 'Criar plano' }).closest('form')!;
    expect(within(form).getByText('O plano precisa permitir ao menos um vídeo ou uma imagem.')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('edits a plan with PATCH', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/plans': { plans: [plan()] },
      'PATCH /api/partner/plans/pl1': (b: unknown) => ({ plan: plan(b as object) }),
    });
    renderAt('/parceiro/planos');
    await userEvent.click(await screen.findByRole('button', { name: 'Editar Ouro' }));
    const name = screen.getByLabelText('Nome do plano');
    expect((name as HTMLInputElement).value).toBe('Ouro');
    expect((screen.getByLabelText('Valor (R$)') as HTMLInputElement).value).toBe('300,00');
    await userEvent.clear(name);
    await userEvent.type(name, 'Ouro Plus');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar plano' }));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({ name: 'Ouro Plus', priceCents: 30000, maxVideos: 2 });
    expect(await screen.findByText('Ouro Plus')).toBeTruthy();
  });
});


describe('TV account', () => {
  it('disconnects every TV after confirmation', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600, tvCodeSet: true } },
      'POST /api/partner/player-sessions/revoke': reply(204),
    });
    renderAt('/parceiro/tv');
    expect(screen.queryByLabelText('Nova senha da TV')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Desconectar todas as TVs' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Desconectar' }));
    expect(calls.some((c) => c.path === '/api/partner/player-sessions/revoke')).toBe(true);
    expect(await screen.findByText(/TVs foram desconectadas/)).toBeTruthy();
  });

  it('generates a TV access code and link, no user or password needed', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600, tvCodeSet: false } },
      'POST /api/partner/player-code': { code: 'K7QM-2XHB-9TRA-WD4N', path: '/player/#K7QM-2XHB-9TRA-WD4N', expiresAt: '2026-10-14T12:00:00Z' },
    });
    renderAt('/parceiro/tv');
    await userEvent.click(await screen.findByRole('button', { name: 'Gerar código de acesso' }));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/partner/player-code')).toBe(true);
    expect(await screen.findByText('K7QM-2XHB-9TRA-WD4N')).toBeTruthy();
    expect(screen.getByText(`${window.location.origin}/player/#K7QM-2XHB-9TRA-WD4N`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Gerar novo código' })).toBeTruthy();
  });

  it('turns direct access on and shows the TV address', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600, playerOpen: false } },
      'PATCH /api/partner/settings': (b: unknown) => ({ partner: { id: 'p1', slug: 'ironberg', ...(b as object) } }),
    });
    renderAt('/parceiro/tv');
    await userEvent.click(await screen.findByLabelText('Ligar acesso direto'));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ playerOpen: true });
    expect(await screen.findByText(`${window.location.origin}/player/ironberg`)).toBeTruthy();
  });

  it('shows what went wrong on the TV', async () => {
    mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600 } },
      'GET /api/partner/tv-events': {
        events: [{ kind: 'load_timeout', detail: 'readyState=1 networkState=2', at: '2026-10-13T12:00:00Z', userAgent: 'Mozilla/5.0 AFTMM Silk/120', receivedAt: '2026-10-13T12:00:30Z' }],
      },
    });
    renderAt('/parceiro/tv');
    expect(await screen.findByText('Vídeo não carregou a tempo')).toBeTruthy();
    expect(screen.getByText(/readyState=1/)).toBeTruthy();
    expect(screen.getByText(/Fire TV/)).toBeTruthy();
  });

  it('names the media of each TV problem and points out the one failing again and again', async () => {
    const jeep = { name: 'jeep.mp4', type: 'video', kind: 'commercial', campaignId: 'c1', campaignName: 'Loja Fit · Ouro' };
    const ev = (o: object) => ({ kind: 'mse_error', detail: 'append refused: QuotaExceededError', at: '2026-11-27T18:00:00Z', userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0)', tvId: null, tvLabel: null, ...o });
    mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600 } },
      'GET /api/partner/tv-events': {
        events: [
          ev({ mediaId: 'm1', media: jeep }),
          ev({ mediaId: 'm1', media: jeep }),
          ev({ mediaId: 'm2', media: { name: null, type: 'video', kind: 'network', campaignId: null, campaignName: null } }),
          ev({ mediaId: 'm3', media: null }),
        ],
      },
    });
    renderAt('/parceiro/tv');
    const summary = (await screen.findByText('Mídias com mais problemas:')).parentElement!;
    expect(within(summary).getByRole('link', { name: 'jeep.mp4 · Loja Fit · Ouro' }).getAttribute('href')).toBe('/parceiro/assinaturas/c1');
    expect(summary.textContent).toContain('2 registros');
    expect(screen.getAllByRole('link', { name: 'jeep.mp4 · Loja Fit · Ouro' })).toHaveLength(3);
    expect(screen.getByText('Conteúdo da rede Kraken')).toBeTruthy();
    expect(screen.getByText('Mídia que não existe mais')).toBeTruthy();
  });

  it('tells problems sent by the current player from those of an older one', async () => {
    const ev = (o: object) => ({ kind: 'stalled', at: '2026-11-27T19:00:00Z', userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0)', tvId: null, tvLabel: null, ...o });
    mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600 } },
      'GET /api/partner/tv-events': {
        version: 'v2',
        events: [ev({ detail: 'um', playerVersion: 'v2' }), ev({ detail: 'dois', playerVersion: 'v1' }), ev({ detail: 'tres', playerVersion: null })],
      },
    });
    renderAt('/parceiro/tv');
    expect((await screen.findByText(/· um$/)).textContent).toContain('· player atual ·');
    expect(screen.getByText(/· dois$/).textContent).toContain('· player anterior ·');
    expect(screen.getByText(/· tres$/).textContent).not.toContain('player');
  });

  it('pages the TV problems ten at a time', async () => {
    const events = Array.from({ length: 12 }, (_, i) => ({
      kind: i === 0 ? 'mse_error' : 'stalled', detail: `evento ${i + 1}`, at: '2026-10-13T12:00:00Z', userAgent: 'Mozilla/5.0 AFTMM Silk/120',
    }));
    mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600 } },
      'GET /api/partner/tv-events': { events },
    });
    renderAt('/parceiro/tv');
    expect(await screen.findByText(/evento 10$/)).toBeTruthy();
    expect(screen.getByText(/Vídeo não pôde entrar na sequência/)).toBeTruthy();
    expect(screen.queryByText(/evento 11$/)).toBeNull();
    expect(screen.getByText('Página 1 de 2')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Mais antigos' }));
    expect(screen.getByText(/evento 12$/)).toBeTruthy();
    expect(screen.queryByText(/evento 1$/)).toBeNull();
  });

  it('lists connected TVs, renames one and disconnects only that one', async () => {
    const recent = new Date(Date.now() - 2 * 60_000).toISOString();
    const tvs = [
      { id: 'a'.repeat(64), label: null, userAgent: 'Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/120', connectedAt: '2026-10-01T12:00:00Z', lastSeenAt: recent, online: true },
      { id: 'b'.repeat(64), label: 'Recepção', userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0)', connectedAt: '2026-09-01T12:00:00Z', lastSeenAt: '2026-10-01T12:00:00Z', online: false },
    ];
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600 } },
      'GET /api/partner/tvs': { tvs },
      [`PATCH /api/partner/tvs/${'a'.repeat(64)}`]: reply(204),
      [`DELETE /api/partner/tvs/${'b'.repeat(64)}`]: reply(204),
    });
    renderAt('/parceiro/tv');
    expect(await screen.findByText('2 conectadas · 1 online agora')).toBeTruthy();
    expect(screen.getByText('vista há 2 min', { exact: false })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Renomear Fire TV' }));
    await userEvent.type(screen.getByLabelText('Nome da TV'), 'Academia');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ label: 'Academia' });
    expect(await screen.findByRole('button', { name: 'Renomear Academia' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Desconectar Recepção' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Desconectar' }));
    expect(calls.some((c) => c.method === 'DELETE' && c.path === `/api/partner/tvs/${'b'.repeat(64)}`)).toBe(true);
    expect(await screen.findByText(/Recepção foi desconectada/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Desconectar Recepção' })).toBeNull();
  });
  it('keeps only TV access here; display options live in Configurações', async () => {
    mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600 } },
    });
    renderAt('/parceiro/tv');
    expect(await screen.findByText('Acesso direto')).toBeTruthy();
    expect(screen.queryByLabelText('Transição entre anúncios')).toBeNull();
    const links = screen.getAllByRole('link', { name: /Configurações/ }).map((l) => l.getAttribute('href'));
    expect(links.length).toBeGreaterThanOrEqual(2); // in the menu and in the page text
    expect(new Set(links)).toEqual(new Set(['/parceiro/configuracoes']));
  });
});

describe('partner settings', () => {
  it('sets the transition, how often TVs look for new ads and the ad order', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner': { partner: { id: 'p1', name: 'Ironberg', slug: 'ironberg', transition: 'fade', transitionMs: 600, refreshSeconds: 300, shuffle: true } },
      'PATCH /api/partner/settings': (b: unknown) => ({ partner: { id: 'p1', slug: 'ironberg', ...(b as object) } }),
    });
    renderAt('/parceiro/configuracoes');
    await waitFor(() => expect((screen.getByLabelText(/Esmaecer/) as HTMLInputElement).checked).toBe(true));
    expect((screen.getByLabelText('Buscar anúncios novos a cada') as HTMLSelectElement).value).toBe('300');
    expect((screen.getByLabelText(/Diferente em cada TV/) as HTMLInputElement).checked).toBe(true);
    await userEvent.click(screen.getByLabelText(/Deslizar/));
    await userEvent.selectOptions(screen.getByLabelText('Duração'), '1000');
    await userEvent.selectOptions(screen.getByLabelText('Buscar anúncios novos a cada'), '15');
    await userEvent.click(screen.getByLabelText(/Mesma ordem em todas/));
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ transition: 'slide', transitionMs: 1000, refreshSeconds: 15, shuffle: false });
    expect(await screen.findByText('Configurações salvas. As TVs aplicam na próxima busca por anúncios.')).toBeTruthy();
  });
});
