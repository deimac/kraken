import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, reply } from './mock-api';
import { renderAt } from './render';

const anonymous = { 'GET /api/auth/me': reply(401, { error: 'unauthenticated' }) };

describe('forgot password', () => {
  it('is reachable from the login page and confirms without telling whether the account exists', async () => {
    const calls = mockApi({ ...anonymous, 'POST /api/auth/password/forgot': reply(204) });
    renderAt('/entrar');
    await userEvent.click(await screen.findByRole('link', { name: 'Esqueci minha senha' }));
    expect(await screen.findByRole('heading', { name: 'Esqueci minha senha' })).toBeTruthy();
    await userEvent.type(screen.getByLabelText('E-mail'), 'g@a.com');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar link' }));
    expect(await screen.findByText(/Se houver uma conta com o e-mail g@a.com/)).toBeTruthy();
    expect(calls.find((c) => c.path === '/api/auth/password/forgot')?.body).toEqual({ email: 'g@a.com' });
  });

  it('explains when recovery by e-mail is not set up', async () => {
    mockApi({ ...anonymous, 'POST /api/auth/password/forgot': reply(503, { error: 'mail_unavailable' }) });
    renderAt('/esqueci-senha');
    await userEvent.type(await screen.findByLabelText('E-mail'), 'g@a.com');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar link' }));
    expect(await screen.findByText(/ainda não está disponível/)).toBeTruthy();
  });
});

describe('reset password', () => {
  it('sends the token from the link with the new password and returns to login', async () => {
    const calls = mockApi({ ...anonymous, 'POST /api/auth/password/reset': reply(204) });
    renderAt('/redefinir-senha#tok-123456789012345678901234');
    await userEvent.type(await screen.findByLabelText('Nova senha'), 'senha-nova-1');
    await userEvent.type(screen.getByLabelText('Repita a nova senha'), 'senha-nova-1');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar nova senha' }));
    expect(await screen.findByText('Senha alterada. Entre com a nova senha.')).toBeTruthy();
    expect(calls.find((c) => c.path === '/api/auth/password/reset')?.body).toEqual({
      token: 'tok-123456789012345678901234', password: 'senha-nova-1',
    });
  });

  it('checks the two passwords before sending', async () => {
    const calls = mockApi({ ...anonymous, 'POST /api/auth/password/reset': reply(204) });
    renderAt('/redefinir-senha#tok-123456789012345678901234');
    await userEvent.type(await screen.findByLabelText('Nova senha'), 'senha-nova-1');
    await userEvent.type(screen.getByLabelText('Repita a nova senha'), 'senha-nova-2');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar nova senha' }));
    expect(await screen.findByText('As duas senhas não são iguais.')).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/auth/password/reset')).toBe(false);
  });

  it('says an expired or used link must be requested again', async () => {
    mockApi({ ...anonymous, 'POST /api/auth/password/reset': reply(400, { error: 'invalid_token' }) });
    renderAt('/redefinir-senha#tok-123456789012345678901234');
    await userEvent.type(await screen.findByLabelText('Nova senha'), 'senha-nova-1');
    await userEvent.type(screen.getByLabelText('Repita a nova senha'), 'senha-nova-1');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar nova senha' }));
    expect(await screen.findByText('Este link expirou ou já foi usado. Peça um novo.')).toBeTruthy();
  });

  it('without a token asks for a new link', async () => {
    mockApi(anonymous);
    renderAt('/redefinir-senha');
    await waitFor(() => expect(screen.getByText(/Link incompleto/)).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Pedir um novo link' })).toBeTruthy();
  });
});
