import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api } from '../api';
import { errorMessage } from '../messages';
import { Field, Notice } from '../ui';
import { AuthShell } from './Login';

export const MIN_PASSWORD = 8;

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/password/forgot', { method: 'POST', body: { email } });
      setSentTo(email.trim());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Esqueci minha senha">
      {sentTo ? (
        <Notice kind="ok">
          Se houver uma conta com o e-mail {sentTo}, enviamos um link para criar uma nova senha. Ele vale por 1 hora.
          Confira também a caixa de spam.
        </Notice>
      ) : (
        <>
          {error && <Notice kind="error">{error}</Notice>}
          <p className="muted">Informe o e-mail com que você entra no Kraken. Enviaremos um link para criar uma nova senha.</p>
          <form className="form" onSubmit={submit}>
            <Field label="E-mail">
              <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </Field>
            <button className="btn btn-primary" type="submit" disabled={busy}>Enviar link</button>
          </form>
        </>
      )}
      <p className="auth-aside"><Link to="/entrar">Voltar para a entrada</Link></p>
    </AuthShell>
  );
}

export function ResetPassword() {
  const location = useLocation();
  const navigate = useNavigate();
  // The link carries the token after "#": read it once, then take it out of the address bar.
  const [token] = useState(() => location.hash.replace(/^#/, ''));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (location.hash) navigate(location.pathname, { replace: true });
  }, [location.hash, location.pathname, navigate]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD) return setError(`A senha precisa ter ao menos ${MIN_PASSWORD} caracteres.`);
    if (password !== confirm) return setError('As duas senhas não são iguais.');
    setBusy(true);
    try {
      await api('/api/auth/password/reset', { method: 'POST', body: { token, password } });
      navigate('/entrar?senha=redefinida', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <AuthShell title="Criar nova senha">
        <Notice kind="error">Link incompleto. Abra o link do e-mail de novo ou peça um novo.</Notice>
        <p className="auth-aside"><Link to="/esqueci-senha">Pedir um novo link</Link></p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Criar nova senha">
      {error && <Notice kind="error">{error}</Notice>}
      <form className="form" onSubmit={submit}>
        <Field label="Nova senha">
          <input type="password" autoComplete="new-password" minLength={MIN_PASSWORD} value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <Field label="Repita a nova senha">
          <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={busy}>Salvar nova senha</button>
      </form>
      <p className="auth-aside">Ao salvar, os acessos abertos com a senha antiga são encerrados.</p>
      <p className="auth-aside"><Link to="/esqueci-senha">Pedir um novo link</Link></p>
    </AuthShell>
  );
}
