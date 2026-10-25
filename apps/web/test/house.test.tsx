import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi } from './mock-api';
import { partnerUser, renderAt } from './render';

const piece = (o: object = {}) => ({
  id: 'm1', mediaType: 'image', mime: 'image/png', durationMs: null, displaySeconds: 10, status: 'approved', reviewReason: null,
  originalName: 'Imagem 01', createdAt: '2026-10-25T12:00:00Z', tvReady: false, tvError: null, ...o,
});
const data = (o: object = {}) => ({
  house: { active: true, frequencyLevel: 'medium', mediaOrder: 'random' },
  media: [piece(), piece({ id: 'm2', originalName: 'Imagem 02', status: 'paused' })],
  totalPlays: 42,
  ...o,
});

describe('Minhas Mídias (partner)', () => {
  it('shows the media with their state and saves the settings as they change', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/house': data(),
      'PATCH /api/partner/house': (b: unknown) => ({ house: { ...data().house, ...(b as object) } }),
    });
    renderAt('/parceiro/minhas-midias');
    expect(await screen.findByRole('heading', { name: 'Minhas Mídias' })).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByText('Pausada', { selector: '.chip' })).toBeTruthy();
    await userEvent.click(screen.getByLabelText(/Exibir minhas mídias nas TVs/));
    await userEvent.click(screen.getByLabelText(/Alta/));
    await userEvent.click(screen.getByLabelText(/Em sequência/));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
      { active: false }, { frequencyLevel: 'high' }, { mediaOrder: 'sequence' },
    ]));
    expect(await screen.findByText('Salvo')).toBeTruthy();
    // In sequence, each media shows its place and can move.
    expect(screen.getByLabelText('Posição 1')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Subir Imagem 01' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('pauses, activates, moves and uploads', async () => {
    const calls = mockApi({
      'GET /api/auth/me': { user: partnerUser },
      'GET /api/partner/house': data({ house: { active: true, frequencyLevel: 'medium', mediaOrder: 'sequence' } }),
      'POST /api/partner/house/media/m1/pause': { piece: piece({ status: 'paused' }) },
      'POST /api/partner/house/media/m2/resume': { piece: piece({ id: 'm2' }) },
      'POST /api/partner/house/media/m1/move': { media: [] },
      'POST /api/partner/house/media': { piece: piece({ id: 'm9' }) },
    });
    renderAt('/parceiro/minhas-midias');
    await userEvent.click(await screen.findByRole('button', { name: 'Pausar Imagem 01' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ativar Imagem 02' }));
    await userEvent.click(screen.getByRole('button', { name: 'Descer Imagem 01' }));
    expect(calls.find((c) => c.path === '/api/partner/house/media/m1/move')!.body).toEqual({ direction: 'down' });
    await userEvent.upload(screen.getByLabelText('Enviar Mídia'), new File(['x'], 'promo.png', { type: 'image/png' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/partner/house/media?displaySeconds=10')).toBe(true));
    expect(calls.some((c) => c.path === '/api/partner/house/media/m1/pause')).toBe(true);
    expect(calls.some((c) => c.path === '/api/partner/house/media/m2/resume')).toBe(true);
  });

  it('invites the first upload', async () => {
    mockApi({ 'GET /api/auth/me': { user: partnerUser }, 'GET /api/partner/house': data({ media: [], totalPlays: 0 }) });
    renderAt('/parceiro/minhas-midias');
    expect(await screen.findByRole('button', { name: /Envie a primeira mídia do seu estabelecimento/ })).toBeTruthy();
  });
});
