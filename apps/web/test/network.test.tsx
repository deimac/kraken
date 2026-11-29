import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { parseConnectionLink } from '../src/pages/admin/Network';
import type { NetworkCampaign } from '../src/types';
import { mockApi } from './mock-api';
import { adminUser, renderAt } from './render';

const partners = [
  { id: 'p1', name: 'Ironberg', slug: 'ironberg', status: 'active' },
  { id: 'p2', name: 'Studio Forma', slug: 'studio-forma', status: 'active' },
  { id: 'p3', name: 'Antigo', slug: 'antigo', status: 'inactive' },
];

const campaign: NetworkCampaign = {
  id: 'n1', name: 'Ofertas da rede', status: 'active', effectiveStatus: 'active', frequencyLevel: 'medium',
  startsAt: '2026-11-01T03:00:00.000Z', endsAt: '2026-12-01T03:00:00.000Z', partnerIds: ['p1'], feed: null,
  pieces: [],
};
const feed = { url: 'https://feed.example.com/x', keyHint: '…a1b2', autoApprove: true, lastSyncAt: null, lastStatus: null, lastError: null, itemsCount: 0 };
const piece = (id: string, status: NetworkCampaign['pieces'][number]['status'], blockKey: string, position: number) => ({
  id, mediaType: 'card' as const, status, displaySeconds: 8, durationMs: null, originalName: `Peça ${id}`, blockKey, position, card: null,
});

const base = { 'GET /api/auth/me': { user: adminUser }, 'GET /api/admin/partners': { partners } };

const list = (campaigns: NetworkCampaign[]) => ({ 'GET /api/admin/network': { campaigns } });

describe('admin network', () => {
  it('shows the empty state, how it works and the menu item', async () => {
    mockApi({ ...base, ...list([]) });
    renderAt('/admin/rede');
    expect(await screen.findByText('Nenhuma campanha de rede')).toBeTruthy();
    expect(screen.getByText('Como funciona')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Rede' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Nova campanha/ })).toBeTruthy();
  });

  it('lists campaigns with where their content stands', async () => {
    mockApi({ ...base, ...list([campaign]) });
    renderAt('/admin/rede');
    expect(await screen.findByText('Conteúdo não conectado')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Ofertas da rede/ }).getAttribute('href')).toBe('/admin/rede/n1');
  });

  it('creates a campaign, connects its content and syncs, in one form', async () => {
    const calls = mockApi({
      ...base,
      ...list([{ ...campaign, feed }]),
      'POST /api/admin/network': (b: unknown) => ({ campaign: { ...campaign, ...(b as object) } }),
      'PUT /api/admin/network/n1/feed': { campaign: { ...campaign, feed } },
      'POST /api/admin/network/n1/feed/sync': { result: { created: 1, updated: 0, removed: 0, failed: 0 }, campaign: { ...campaign, feed } },
    });
    renderAt('/admin/rede/nova');
    await userEvent.type(await screen.findByLabelText('Nome'), 'Ofertas da rede');
    await userEvent.clear(screen.getByLabelText('Início'));
    await userEvent.type(screen.getByLabelText('Início'), '2026-11-01');
    await userEvent.type(screen.getByLabelText('Fim'), '2026-11-30');
    await userEvent.click(await screen.findByLabelText('Ironberg'));
    await userEvent.type(screen.getByLabelText('Link de conexão'), 'https://feed.example.com/x#chave=segredo-a1b2');
    await userEvent.click(screen.getByRole('button', { name: 'Criar campanha' }));
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/network')!.body as Record<string, unknown>;
    expect(post).toMatchObject({ name: 'Ofertas da rede', frequencyLevel: 'medium', partnerIds: ['p1'] });
    await vi.waitFor(() => expect(calls.some((c) => c.path === '/api/admin/network/n1/feed/sync')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ url: 'https://feed.example.com/x', key: 'segredo-a1b2', autoApprove: true });
    expect(await screen.findByRole('heading', { name: 'Ofertas da rede' })).toBeTruthy();
  });

  it('asks for at least one partner', async () => {
    const calls = mockApi({ ...base, ...list([]) });
    renderAt('/admin/rede/nova');
    await userEvent.type(await screen.findByLabelText('Nome'), 'Ofertas');
    await userEvent.type(screen.getByLabelText('Fim'), '2099-11-30');
    await userEvent.click(screen.getByRole('button', { name: 'Criar campanha' }));
    expect(await screen.findByText('Escolha pelo menos um parceiro.')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('selects all active partners', async () => {
    mockApi({ ...base, ...list([]) });
    renderAt('/admin/rede/nova');
    await userEvent.click(await screen.findByRole('button', { name: 'Todos' }));
    expect((screen.getByLabelText('Ironberg') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Studio Forma') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText(/Antigo/) as HTMLInputElement).disabled).toBe(true);
  });

  it('connects the content on the campaign page and shows the sync result', async () => {
    const calls = mockApi({
      ...base,
      ...list([campaign]),
      'PUT /api/admin/network/n1/feed': { campaign: { ...campaign, feed } },
      'POST /api/admin/network/n1/feed/sync': {
        result: { created: 3, updated: 1, removed: 2, failed: 0 },
        campaign: { ...campaign, feed: { ...feed, lastSyncAt: new Date().toISOString(), lastStatus: 'ok', itemsCount: 4 } },
      },
    });
    renderAt('/admin/rede/n1');
    expect(await screen.findByText(/Sem conteúdo conectado/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Link de conexão'), 'https://feed.example.com/x#chave=segredo-a1b2');
    await userEvent.click(screen.getByRole('button', { name: 'Conectar e sincronizar' }));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ url: 'https://feed.example.com/x', key: 'segredo-a1b2', autoApprove: true });
    expect(await screen.findByText(/3 criadas, 1 atualizadas, 2 removidas, 0 com falha/)).toBeTruthy();
    expect(screen.getByText(/4 peças/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Sincronizar agora' }));
    expect(calls.filter((c) => c.path === '/api/admin/network/n1/feed/sync')).toHaveLength(2);
  });

  it('approves a pending piece, grouped by block', async () => {
    const withPieces = { ...campaign, feed, pieces: [piece('a', 'approved', 'k1', 0), piece('b', 'pending_review', 'k2', 0)] };
    const calls = mockApi({
      ...base,
      ...list([withPieces]),
      'POST /api/admin/network/n1/pieces/b/approve': { campaign: { ...withPieces, pieces: [withPieces.pieces[0], { ...withPieces.pieces[1], status: 'approved' }] } },
    });
    renderAt('/admin/rede/n1');
    const block2 = await screen.findByRole('group', { name: 'Bloco 2' });
    expect(within(block2).getByText('Peça b')).toBeTruthy();
    await userEvent.click(within(block2).getByRole('button', { name: 'Aprovar Peça b' }));
    expect(calls.some((c) => c.path === '/api/admin/network/n1/pieces/b/approve')).toBe(true);
    expect(await screen.findAllByText('Aprovada')).toHaveLength(2);
  });

  it('asks for the key when the link has none', async () => {
    const calls = mockApi({ ...base, ...list([campaign]) });
    renderAt('/admin/rede/n1');
    await userEvent.type(await screen.findByLabelText('Link de conexão'), 'https://feed.example.com/x');
    await userEvent.click(screen.getByRole('button', { name: 'Conectar e sincronizar' }));
    expect(await screen.findByText(/O link não tem a chave/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});

describe('parseConnectionLink', () => {
  it('splits the key after # from the address', () => {
    expect(parseConnectionLink(' https://a.co/f/feed#chave=abc%20d ')).toEqual({ url: 'https://a.co/f/feed', key: 'abc d' });
    expect(parseConnectionLink('https://a.co/feed#key=xyz')).toEqual({ url: 'https://a.co/feed', key: 'xyz' });
    expect(parseConnectionLink('https://a.co/feed')).toEqual({ url: 'https://a.co/feed', key: null });
    expect(parseConnectionLink('ftp://a.co/feed#chave=x')).toBeNull();
    expect(parseConnectionLink('não é link')).toBeNull();
  });
});
