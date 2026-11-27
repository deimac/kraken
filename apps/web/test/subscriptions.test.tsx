import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, reply } from './mock-api';
import { advertiserUser, partnerUser, renderAt } from './render';

const sub = (o: object = {}) => ({
  id: 'c1', kind: 'commercial', name: 'Loja Fit · Ouro', status: 'active', effectiveStatus: 'active', frequencyLevel: 'high',
  startsAt: '2026-11-01T03:00:00.000Z', endsAt: '2026-12-01T03:00:00.000Z', priceCents: 30000, paymentStatus: 'pending',
  advertiserId: 'a1', advertiserName: 'Loja Fit', planName: 'Ouro', pieces: { approved: 2, pending: 1 }, ...o,
});
const plan = {
  id: 'pl1', name: 'Ouro', description: '', frequencyLevel: 'high', active: true, maxVideos: 2, maxImages: 1, maxVideoSeconds: 30,
  priceCents: 30000, periodMonths: 1,
};
const piece = (o: object = {}) => ({
  id: 'm1', mediaType: 'video', mime: 'video/mp4', durationMs: 15000, displaySeconds: null, status: 'approved', reviewReason: null,
  originalName: 'jeep.mp4', createdAt: '2026-11-01T12:00:00Z', tvReady: true, tvError: null, ...o,
});
const detail = (o: object = {}) => ({
  campaign: sub(), plan, usage: { videos: 1, images: 1 }, totalPlays: 128,
  pieces: [piece(), piece({ id: 'm2', mediaType: 'image', mime: 'image/png', durationMs: null, displaySeconds: 10, status: 'pending_review', originalName: 'banner.png' })],
  reviews: [{ action: 'created', reason: null, mediaId: null, createdAt: '2026-11-01T12:00:00Z' }],
  ...o,
});

describe('subscription list', () => {
  it('shows stats, advertiser and plan, pieces and payment; old address redirects', async () => {
    mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/campaigns': { campaigns: [sub(), sub({ id: 'c2', name: 'Clínica · Bronze', status: 'paused', effectiveStatus: 'paused', paymentStatus: 'paid', pieces: { approved: 0, pending: 0 } })] },
    });
    renderAt('/parceiro/campanhas');
    expect(await screen.findByRole('heading', { name: 'Assinaturas' })).toBeTruthy();
    const row = (await screen.findAllByRole('link', { name: /Loja Fit/ })).find((a) => a.getAttribute('href') === '/parceiro/assinaturas/c1')!;
    expect(within(row).getByText('Loja Fit', { selector: 'strong' })).toBeTruthy();
    expect(within(row).getByText('Plano Ouro')).toBeTruthy();
    // A custom subscription name shows under the subscriber; the default "advertiser · plan" one would repeat it.
    expect(screen.getByText(/Clínica · Bronze/)).toBeTruthy();
    expect(screen.getByText('No ar', { selector: '.stat-label' }).parentElement!.textContent).toContain('1');
    expect(screen.getByText('Pausadas', { selector: '.stat-label' }).parentElement!.textContent).toContain('1');
    expect(screen.getByText('Aguardando Aprovação', { selector: '.stat-label' }).parentElement!.textContent).toContain('1');
    expect(screen.getByText(/2 mídias no ar · 1 aguardando/)).toBeTruthy();
    expect(screen.getByText('Pagamento pendente', { selector: '.chip' })).toBeTruthy();
  });
});

describe('creating a subscription', () => {
  it('partner picks advertiser and plan; end date follows the plan period', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/advertisers': { advertisers: [{ id: 'a1', name: 'Loja Fit', personType: 'pj', source: 'manual' }] },
      'GET /api/partner/plans': { plans: [plan] },
      'POST /api/campaigns': reply(201, { campaign: sub({ id: 'c9' }) }),
      'GET /api/campaigns/c9': detail(),
    });
    renderAt('/parceiro/assinaturas/nova');
    await screen.findByRole('option', { name: 'Loja Fit' });
    await screen.findByRole('option', { name: 'Ouro' });
    await userEvent.selectOptions(screen.getByLabelText('Anunciante'), 'a1');
    await userEvent.selectOptions(screen.getByLabelText('Plano'), 'pl1');
    expect(screen.getByText('2 vídeos de até 30 s')).toBeTruthy();
    expect(screen.getByText('1 imagem')).toBeTruthy();
    const start = screen.getByLabelText('Primeiro dia');
    await userEvent.clear(start);
    await userEvent.type(start, '2026-11-01');
    await waitFor(() => expect((screen.getByLabelText('Último dia') as HTMLInputElement).value).toBe('2026-11-30'));
    await userEvent.click(screen.getByRole('button', { name: 'Criar assinatura' }));
    const body = calls.find((c) => c.method === 'POST')!.body as Record<string, string>;
    expect(body).toMatchObject({ advertiserId: 'a1', planId: 'pl1' });
    expect(body.name).toBeUndefined();
    expect(new Date(body.endsAt!).getTime() - new Date(body.startsAt!).getTime()).toBe(30 * 86_400_000);
    expect(await screen.findByRole('heading', { name: 'Loja Fit · Ouro' })).toBeTruthy();
  });
});

describe('subscription page (partner)', () => {
  it('shows plan usage and pieces; approves, rejects, pauses and marks payment', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/campaigns/c1': detail(),
      'POST /api/campaigns/c1/pieces/m2/approve': { piece: piece({ id: 'm2', status: 'approved' }) },
      'POST /api/campaigns/c1/pieces/m2/reject': { piece: piece({ id: 'm2', status: 'rejected' }) },
      'POST /api/campaigns/c1/pause': { campaign: sub({ status: 'paused', effectiveStatus: 'paused' }) },
      'PATCH /api/campaigns/c1/payment': { campaign: sub({ paymentStatus: 'paid' }) },
    });
    renderAt('/parceiro/assinaturas/c1');
    expect(await screen.findByRole('heading', { name: 'Loja Fit · Ouro' })).toBeTruthy();
    expect(screen.getByText('Vídeos').parentElement!.textContent).toContain('1/2');
    expect(screen.getByText('Imagens').parentElement!.textContent).toContain('1/1');
    expect(screen.getByText('128').parentElement!.textContent).toContain('exibições até agora');
    expect(screen.getByText('jeep.mp4')).toBeTruthy();
    expect(screen.getByText('Otimizado para TV')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Assinante\s*Loja Fit/ }).getAttribute('href')).toBe('/parceiro/anunciantes/a1');
    await userEvent.click(screen.getByRole('button', { name: 'Aprovar banner.png' }));
    expect(calls.some((c) => c.path === '/api/campaigns/c1/pieces/m2/approve')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Recusar banner.png' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Motivo'), 'Logo cortado');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Recusar' }));
    expect(calls.find((c) => c.path === '/api/campaigns/c1/pieces/m2/reject')!.body).toEqual({ reason: 'Logo cortado' });
    await userEvent.click(screen.getByRole('button', { name: 'Pausar' }));
    expect(calls.some((c) => c.path === '/api/campaigns/c1/pause')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Marcar como pago' }));
    expect(calls.find((c) => c.path === '/api/campaigns/c1/payment')!.body).toEqual({ paymentStatus: 'paid' });
  });

  it('changes the period: adds one plan period to the last day and shows the old period in the history', async () => {
    let saved = false;
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/campaigns/c1': () =>
        saved
          ? detail({
              campaign: sub({ endsAt: '2027-01-01T03:00:00.000Z' }),
              reviews: [
                { action: 'created', reason: null, mediaId: null, createdAt: '2026-11-01T12:00:00Z' },
                { action: 'period_changed', reason: '2026-11-01T03:00:00.000Z/2026-12-01T03:00:00.000Z', mediaId: null, createdAt: '2026-11-20T12:00:00Z' },
              ],
            })
          : detail(),
      'PATCH /api/campaigns/c1': () => {
        saved = true;
        return { campaign: sub({ endsAt: '2027-01-01T03:00:00.000Z' }) };
      },
    });
    renderAt('/parceiro/assinaturas/c1');
    await userEvent.click(await screen.findByRole('button', { name: 'Alterar período' }));
    const dialog = screen.getByRole('dialog');
    expect((within(dialog).getByLabelText('Primeiro dia') as HTMLInputElement).value).toBe('2026-11-01');
    expect((within(dialog).getByLabelText('Último dia') as HTMLInputElement).value).toBe('2026-11-30');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Somar 1 mês' }));
    expect((within(dialog).getByLabelText('Último dia') as HTMLInputElement).value).toBe('2026-12-31');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar período' }));
    const body = calls.find((c) => c.method === 'PATCH' && c.path === '/api/campaigns/c1')!.body as Record<string, string>;
    expect(new Date(body.endsAt!).getTime() - new Date(body.startsAt!).getTime()).toBe(61 * 86_400_000);
    expect(await screen.findByText('Período atualizado.')).toBeTruthy();
    expect(screen.getByText(/antes: 01\/11\/2026 a 30\/11\/2026/)).toBeTruthy();
  });

  it('shows the history newest first, ten per page', async () => {
    const reviews = [
      { action: 'created', reason: null, mediaId: null, createdAt: '2026-11-01T12:00:00Z' },
      ...Array.from({ length: 11 }, (_, i) => ({
        action: i % 2 ? 'resumed' : 'paused', reason: null, mediaId: null, createdAt: `2026-11-${String(i + 2).padStart(2, '0')}T12:00:00Z`,
      })),
    ];
    mockApi({ 'GET /api/auth/me': { user: partnerUser }, 'GET /api/campaigns/c1': detail({ reviews }) });
    renderAt('/parceiro/assinaturas/c1');
    const list = (await screen.findByRole('heading', { name: 'Histórico' })).nextElementSibling as HTMLElement;
    const rows = () => [...list.querySelectorAll('.row')].map((r) => r.querySelector('.row-main > div')!.textContent);
    expect(rows()).toHaveLength(10);
    expect(rows()[0]).toBe('Pausada');
    expect(screen.getByText('Página 1 de 2')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Mais recentes' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Mais antigos' }));
    expect(rows()).toEqual(['Pausada', 'Assinatura criada']);
    expect(screen.getByText('Página 2 de 2')).toBeTruthy();
  });

  it('uploads several files, reporting each result', async () => {
    let n = 0;
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/campaigns/c1': detail(),
      'POST /api/campaigns/c1/pieces': () => (++n === 1 ? reply(201, { piece: piece({ id: 'm9' }) }) : reply(409, { error: 'plan_limit' })),
    });
    renderAt('/parceiro/assinaturas/c1');
    const input = (await screen.findByLabelText('Enviar Mídia')) as HTMLInputElement;
    await userEvent.upload(input, [
      new File(['a'], 'a.mp4', { type: 'video/mp4' }),
      new File(['b'], 'b.mp4', { type: 'video/mp4' }),
    ]);
    await waitFor(() => expect(calls.filter((c) => c.path.startsWith('/api/campaigns/c1/pieces')).length).toBe(2));
    expect(await screen.findByText(/b.mp4: O plano desta assinatura não tem mais vagas/)).toBeTruthy();
  });
});

describe('subscription page (advertiser)', () => {
  it('cannot manage the subscription but can withdraw its pending pieces', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: advertiserUser },
      'GET /api/campaigns/c1': detail(),
      'POST /api/campaigns/c1/pieces/m2/remove': { piece: piece({ id: 'm2', status: 'removed' }) },
    });
    renderAt('/anunciante/assinaturas/c1');
    expect(await screen.findByRole('heading', { name: 'Loja Fit · Ouro' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pausar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aprovar banner.png' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remover jeep.mp4' })).toBeNull();
    expect(screen.getByText(/passam pela aprovação/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Minhas Mídias' })).toBeTruthy();
    expect(screen.queryByLabelText('Segundos por imagem')).toBeNull();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Minhas Assinaturas' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Remover banner.png' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remover' }));
    expect(calls.some((c) => c.path === '/api/campaigns/c1/pieces/m2/remove')).toBe(true);
  });
});

describe('subscription page header and media panel', () => {
  it('shows what the plan covers, its price and payment to the advertiser', async () => {
    mockApi({
      'GET /api/auth/me': { user: advertiserUser },
      'GET /api/campaigns/c1': detail({ plan: { ...plan, description: 'Mais exibições no horário nobre' } }),
    });
    renderAt('/anunciante/assinaturas/c1');
    const hero = (await screen.findByRole('heading', { name: 'Loja Fit · Ouro' })).closest('section')!;
    expect(within(hero).getByText('Mais exibições no horário nobre')).toBeTruthy();
    expect(within(hero).getByText('R$ 300,00/mês')).toBeTruthy();
    expect(within(hero).getByText('Pagamento pendente')).toBeTruthy();
    expect(within(hero).getByText('até 30 s cada')).toBeTruthy();
    expect(within(hero).getByText('Alta')).toBeTruthy();
    expect(within(hero).getByText('01/11/2026 a 30/11/2026', { exact: false })).toBeTruthy();
  });

  it('filters media by status', async () => {
    mockApi({ 'GET /api/auth/me': { user: advertiserUser }, 'GET /api/campaigns/c1': detail() });
    renderAt('/anunciante/assinaturas/c1');
    await userEvent.click(await screen.findByRole('button', { name: /Aguardando Aprovação/ }));
    expect(screen.getByText('banner.png')).toBeTruthy();
    expect(screen.queryByText('jeep.mp4')).toBeNull();
    expect(screen.queryByRole('button', { name: /Recusadas/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Todas/ }));
    expect(screen.getByText('jeep.mp4')).toBeTruthy();
  });

  it('invites the first upload when there is no media yet', async () => {
    mockApi({ 'GET /api/auth/me': { user: advertiserUser }, 'GET /api/campaigns/c1': detail({ pieces: [] }) });
    renderAt('/anunciante/assinaturas/c1');
    expect(await screen.findByRole('button', { name: /Envie seu primeiro vídeo ou imagem/ })).toBeTruthy();
  });
});
