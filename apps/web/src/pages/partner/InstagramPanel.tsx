import { IconBrandInstagram } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../../api';
import { formatDate } from '../../format';
import { codeMessage, errorMessage } from '../../messages';
import { Notice, Panel } from '../../ui';

interface Connection {
  username: string;
  accountType: string;
  status: 'connected' | 'needs_reconnect';
  expiresAt: string;
  lastError: string | null;
  connectedAt: string;
}

interface InstagramState {
  available: boolean;
  reason?: 'nao_configurado' | 'plano';
  connection: Connection | null;
}

const CONNECT = '/api/partner/instagram/connect';
const ACCOUNT_TYPE: Record<string, string> = { BUSINESS: 'Conta comercial', MEDIA_CREATOR: 'Conta de criador' };

function returnNotice(params: URLSearchParams): { kind: 'ok' | 'error' | 'info'; text: string } | null {
  switch (params.get('instagram')) {
    case 'ok':
      return { kind: 'ok', text: 'Instagram conectado.' };
    case 'cancelado':
      return { kind: 'info', text: 'Conexão cancelada.' };
    case 'erro':
      return { kind: 'error', text: codeMessage(params.get('motivo') ?? '') };
    default:
      return null;
  }
}

/** The brand's Instagram, where the subscribers' Stories are published. Shown only when the integration is configured. */
export function InstagramPanel() {
  const [state, setState] = useState<InstagramState | null>(null);
  const [params, setParams] = useSearchParams();
  const [msg, setMsg] = useState(() => returnNotice(params));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The notice from the Instagram login is shown once; the address goes back to plain Configurações.
    if (params.has('instagram')) setParams({}, { replace: true });
    api<InstagramState>('/api/partner/instagram')
      .then(setState)
      .catch((e) => setMsg({ kind: 'error', text: errorMessage(e) }));
  }, []);

  async function disconnect() {
    if (!window.confirm('Desconectar o Instagram? Você pode remover o app do Kraken também nas configurações do Instagram.')) return;
    setBusy(true);
    try {
      await api('/api/partner/instagram/disconnect', { method: 'POST' });
      setState((s) => (s ? { ...s, connection: null } : s));
      setMsg(null);
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  if (!state) return msg?.kind === 'error' ? <Notice kind="error">{msg.text}</Notice> : null;
  if (state.reason === 'nao_configurado') return null;
  const c = state.connection;

  return (
    <Panel
      title="Instagram"
      description="Publique Stories dos seus assinantes no Instagram da marca."
      icon={<IconBrandInstagram size={18} />}
    >
      <div className="settings-stack">
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        {!state.available && <Notice kind="info">Disponível em planos com Instagram Stories. Fale com a Kraken.</Notice>}
        {c && c.status === 'needs_reconnect' && <Notice kind="error">{c.lastError ?? 'Reconecte o Instagram.'}</Notice>}
        {c ? (
          <div className="row">
            <div className="row-main">
              <div>@{c.username}</div>
              <div className="row-sub">
                {ACCOUNT_TYPE[c.accountType] ?? c.accountType} · Conectado em {formatDate(c.connectedAt)}
                {c.status === 'connected' && ` · Renovação automática até ${formatDate(c.expiresAt)}`}
              </div>
            </div>
            {state.available && c.status === 'needs_reconnect' && <a className="btn btn-primary" href={CONNECT}>Reconectar</a>}
            <button className="btn" type="button" disabled={busy} onClick={disconnect}>Desconectar</button>
          </div>
        ) : (
          state.available && (
            <div className="actions">
              <a className="btn btn-primary" href={CONNECT}>Conectar Instagram</a>
            </div>
          )
        )}
      </div>
    </Panel>
  );
}
