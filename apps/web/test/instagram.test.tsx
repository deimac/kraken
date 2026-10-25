import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from './mock-api';
import { partnerUser, renderAt } from './render';

const partner = { partner: { transition: 'fade', transitionMs: 600, refreshSeconds: 300, shuffle: true } };
const connection = (o: object = {}) => ({
  username: 'ironberg', accountType: 'BUSINESS', status: 'connected', expiresAt: '2026-12-20T12:00:00Z',
  lastError: null, connectedAt: '2026-10-25T12:00:00Z', ...o,
});
const routes = (instagram: unknown, extra: Record<string, unknown> = {}) => ({
  'GET /api/auth/me': { user: partnerUser },
  'GET /api/partner': partner,
  'GET /api/partner/instagram': instagram,
  ...extra,
});

afterEach(() => vi.restoreAllMocks());

describe('Instagram panel (partner settings)', () => {
  it('hidden when not configured', async () => {
    mockApi(routes({ available: false, reason: 'nao_configurado', connection: null }));
    renderAt('/parceiro/configuracoes');
    expect(await screen.findByRole('heading', { name: 'Configurações' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Instagram' })).toBeNull());
  });

  it('plan without the feature', async () => {
    mockApi(routes({ available: false, reason: 'plano', connection: null }));
    renderAt('/parceiro/configuracoes');
    expect(await screen.findByText('Disponível em planos com Instagram Stories. Fale com a Kraken.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Conectar Instagram' })).toBeNull();
  });

  it('connect link', async () => {
    mockApi(routes({ available: true, connection: null }));
    renderAt('/parceiro/configuracoes');
    const link = await screen.findByRole('link', { name: 'Conectar Instagram' });
    expect(link.getAttribute('href')).toBe('/api/partner/instagram/connect');
    expect(screen.getByText('Publique Stories dos seus assinantes no Instagram da marca.')).toBeTruthy();
  });

  it('connected, then disconnect', async () => {
    const calls = mockApi(routes({ available: true, connection: connection() }, { 'POST /api/partner/instagram/disconnect': { ok: true } }));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderAt('/parceiro/configuracoes');
    expect(await screen.findByText('@ironberg')).toBeTruthy();
    expect(screen.getByText(/Conta comercial/)).toBeTruthy();
    expect(screen.getByText(/Renovação automática até 20\/12\/2026/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Desconectar' }));
    expect(window.confirm).toHaveBeenCalledWith(
      'Desconectar o Instagram? Você pode remover o app do Kraken também nas configurações do Instagram.',
    );
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/partner/instagram/disconnect')).toBe(true);
    expect(await screen.findByRole('link', { name: 'Conectar Instagram' })).toBeTruthy();
  });

  it('needs reconnect', async () => {
    mockApi(routes({ available: true, connection: connection({ status: 'needs_reconnect', lastError: 'A conexão expirou. Reconecte o Instagram.' }) }));
    renderAt('/parceiro/configuracoes');
    expect(await screen.findByText('A conexão expirou. Reconecte o Instagram.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Reconectar' }).getAttribute('href')).toBe('/api/partner/instagram/connect');
  });

  it('plan lost while connected only allows disconnecting', async () => {
    mockApi(routes({ available: false, reason: 'plano', connection: connection() }));
    renderAt('/parceiro/configuracoes');
    expect(await screen.findByText('Disponível em planos com Instagram Stories. Fale com a Kraken.')).toBeTruthy();
    expect(screen.getByText('@ironberg')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Desconectar' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Conectar|Reconectar/ })).toBeNull();
  });

  it('oauth return messages', async () => {
    mockApi(routes({ available: true, connection: connection() }));
    const { unmount } = renderAt('/parceiro/configuracoes?instagram=ok');
    expect(await screen.findByText('Instagram conectado.')).toBeTruthy();
    unmount();
    mockApi(routes({ available: true, connection: null }));
    renderAt('/parceiro/configuracoes?instagram=erro&motivo=ja_conectada');
    expect(await screen.findByText('Esta conta já está conectada a outro parceiro.')).toBeTruthy();
  });
});
