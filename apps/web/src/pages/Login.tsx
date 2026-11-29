import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { homeFor, useAuth } from '../auth';
import { errorMessage } from '../messages';
import { ThemeToggle } from '../ThemeToggle';
import { Field, Notice } from '../ui';

/** Only in-app absolute paths; rejects "//host", backslashes and control characters (open redirect). */
export function safeReturnPath(back: string | null): string | null {
  if (!back || !back.startsWith('/') || back.startsWith('//') || back.includes('\\')) return null;
  if ([...back].some((ch) => ch.charCodeAt(0) < 0x20)) return null;
  return back;
}

/** The centered card with the brand used by the sign-in and password recovery pages. */
export function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="center-page">
      <div className="card auth-card">
        <div className="auth-brand">
          <img src="/kraken-symbol.png" alt="" />
          <strong>KRAKEN ADS</strong>
          <span>Smart media network</span>
        </div>
        <div className="page-header">
          <h1>{title}</h1>
          <ThemeToggle />
        </div>
        {children}
      </div>
    </div>
  );
}

export function Login() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Signing in sets the user before navigate() runs: this redirect must honour the return path too.
  if (user) return <Navigate to={safeReturnPath(params.get('voltar')) ?? homeFor(user)} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const u = await login(email, password);
      navigate(safeReturnPath(params.get('voltar')) ?? homeFor(u), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Entrar">
      {params.get('senha') === 'redefinida' && <Notice kind="ok">Senha alterada. Entre com a nova senha.</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      <form className="form" onSubmit={submit}>
        <Field label="E-mail">
          <input type="text" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Senha">
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={busy}>Entrar</button>
      </form>
      <p className="auth-aside"><Link to="/esqueci-senha">Esqueci minha senha</Link></p>
    </AuthShell>
  );
}
