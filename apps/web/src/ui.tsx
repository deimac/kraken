import {
  IconAd2, IconBuildingCommunity, IconChevronLeft, IconChevronRight, IconBuildingStore, IconChartBar, IconDeviceTv, IconPhotoVideo, IconShieldCheck, IconWorld,
  IconSettings, IconHome, IconLogout, IconReceipt, IconReceipt2, IconSearch, IconSpeakerphone, IconTags, IconUsersGroup,
} from '@tabler/icons-react';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { useAuth } from './auth';
import { STATUS_LABEL, statusTone } from './format';
import { ThemeToggle } from './ThemeToggle';
import type { EffectiveStatus, Role } from './types';

const NAV: Record<Exclude<Role, 'player'>, { to: string; label: string; icon: ReactNode }[]> = {
  admin: [
    { to: '/admin/inicio', label: 'Início', icon: <IconHome size={18} /> },
    { to: '/admin/parceiros', label: 'Parceiros', icon: <IconUsersGroup size={18} /> },
    { to: '/admin/planos-kraken', label: 'Planos Kraken', icon: <IconReceipt size={18} /> },
    { to: '/admin/institucionais', label: 'Institucionais', icon: <IconSpeakerphone size={18} /> },
    { to: '/admin/rede', label: 'Rede', icon: <IconWorld size={18} /> },
    { to: '/admin/relatorios', label: 'Relatórios', icon: <IconChartBar size={18} /> },
  ],
  partner_user: [
    { to: '/parceiro/inicio', label: 'Início', icon: <IconHome size={18} /> },
    { to: '/parceiro/assinaturas', label: 'Assinaturas', icon: <IconReceipt2 size={18} /> },
    { to: '/parceiro/anunciantes', label: 'Anunciantes', icon: <IconBuildingStore size={18} /> },
    { to: '/parceiro/minhas-midias', label: 'Minhas Mídias', icon: <IconPhotoVideo size={18} /> },
    { to: '/parceiro/planos', label: 'Planos de anúncio', icon: <IconTags size={18} /> },
    { to: '/parceiro/tv', label: 'Conta da TV', icon: <IconDeviceTv size={18} /> },
    { to: '/parceiro/relatorios', label: 'Relatórios', icon: <IconChartBar size={18} /> },
    { to: '/parceiro/configuracoes', label: 'Configurações', icon: <IconSettings size={18} /> },
  ],
  advertiser: [
    { to: '/anunciante/inicio', label: 'Início', icon: <IconHome size={18} /> },
    { to: '/anunciante/assinaturas', label: 'Minhas Assinaturas', icon: <IconReceipt2 size={18} /> },
    { to: '/anunciante/relatorios', label: 'Relatórios', icon: <IconChartBar size={18} /> },
  ],
};

const ROLE_INFO: Record<Exclude<Role, 'player'>, { label: string; icon: ReactNode }> = {
  admin: { label: 'Admin', icon: <IconShieldCheck size={16} /> },
  partner_user: { label: 'Parceiro', icon: <IconBuildingCommunity size={16} /> },
  advertiser: { label: 'Anunciante', icon: <IconAd2 size={16} /> },
};

/** Which area the user is in and for whom: role, its icon and the partner/advertiser name. */
export function RoleBadge({ role, orgName }: { role: Exclude<Role, 'player'>; orgName?: string | null }) {
  const info = ROLE_INFO[role];
  return (
    <div className={`role-badge role-${role}`}>
      <span className="role-icon" aria-hidden="true">{info.icon}</span>
      <div className="role-text">
        <strong>{info.label}</strong>
        {orgName && <span>{orgName}</span>}
      </div>
    </div>
  );
}

export function Layout({ role }: { role: Exclude<Role, 'player'> }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  return (
    <div className="shell">
      <nav className="side" aria-label="Menu principal">
        <div className="brand"><img className="brand-mark" src="/kraken-symbol.png" alt="" />Kraken Ads</div>
        {NAV[role].map((item) => (
          <NavLink key={item.to} to={item.to} className="nav-link">
            {item.icon}
            {item.label}
          </NavLink>
        ))}
        <div className="side-foot">
          <RoleBadge role={role} orgName={user?.orgName} />
          <span>{user?.email}</span>
          <div className="side-actions">
            <ThemeToggle />
            <button
              type="button"
              className="btn-icon"
              aria-label="Sair"
              onClick={async () => {
                await logout();
                navigate('/entrar');
              }}
            >
              <IconLogout size={18} />
            </button>
          </div>
        </div>
      </nav>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

export function Badge({ status }: { status: EffectiveStatus }) {
  return <span className={`badge badge-${statusTone(status)}`}>{STATUS_LABEL[status]}</span>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'ok' | 'info'; children: ReactNode }) {
  return (
    <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

/** A titled section of a page: heading, optional one-line explanation and action, then content. */
export function Panel({ title, description, icon, action, children, className = '' }: {
  title: string; description?: ReactNode; icon?: ReactNode; action?: ReactNode; children: ReactNode; className?: string;
}) {
  const id = useId();
  return (
    <section className={`panel ${className}`.trim()} aria-labelledby={id}>
      <div className="panel-head">
        {icon && <span className="panel-icon" aria-hidden="true">{icon}</span>}
        <div className="panel-title">
          <h2 id={id}>{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Radio options shown as selectable cards, each with an optional hint. */
export function ChoiceCards<T extends string>({ legend, name, value, options, onChange, disabled }: {
  legend: string; name: string; value: T; options: { value: T; label: string; hint?: string; icon?: ReactNode }[];
  onChange: (v: T) => void; disabled?: boolean;
}) {
  return (
    <fieldset className="choices" disabled={disabled}>
      <legend>{legend}</legend>
      <div className="choice-grid">
        {options.map((o) => (
          <label key={o.value} className={`choice${value === o.value ? ' is-on' : ''}`}>
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
            {o.icon && <span className="choice-icon" aria-hidden="true">{o.icon}</span>}
            <span className="choice-text">
              <strong>{o.label}</strong>
              {o.hint && <span>{o.hint}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function StatCard({ icon, label, value, hint }: { icon?: ReactNode; label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      {icon && <div className="stat-icon" aria-hidden="true">{icon}</div>}
      <div>
        <span className="stat-label">{label}</span>
        <strong className="stat-value">{value}</strong>
        {hint && <span className="stat-hint">{hint}</span>}
      </div>
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="search">
      <IconSearch size={16} aria-hidden="true" />
      <input type="search" aria-label="Buscar" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon" aria-hidden="true">{icon}</div>}
      <strong>{title}</strong>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

export function IconButton({ icon, label, className = 'btn', ...rest }: { icon: ReactNode; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={className} {...rest}>
      {icon}
      {label}
    </button>
  );
}

export function ConfirmDialog(props: {
  open: boolean; title: string; children?: ReactNode; confirmLabel: string; danger?: boolean; busy?: boolean;
  onConfirm: () => void; onCancel: () => void;
}) {
  const { open, title, children, confirmLabel, danger, busy, onConfirm, onCancel } = props;
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onCancel]);
  if (!open) return null;
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        {children && <div className="dialog-body">{children}</div>}
        <div className="dialog-actions">
          <button ref={cancelRef} type="button" className="btn" onClick={onCancel}>Cancelar</button>
          <button type="button" className={danger ? 'btn btn-danger-solid' : 'btn btn-primary'} disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

const num = (v: number) => v.toLocaleString('pt-BR');

/**
 * Single-series bar chart (no legend: the caption names the series). The bars are visual only, with a mouse tooltip;
 * screen readers and keyboard users get the same numbers from the table, so there are no extra tab stops.
 */
export function BarChart({ label, data, format = (s) => s }: {
  label: string; data: { label: string; value: number }[]; format?: (label: string) => string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const captionId = useId();
  const max = Math.max(1, ...data.map((d) => d.value));
  // Keep axis labels readable: at most ~8 of them, always including the last day.
  const every = Math.max(1, Math.ceil(data.length / 8));
  return (
    <figure className="chart" aria-labelledby={captionId}>
      <figcaption id={captionId} className="visually-hidden">{label}</figcaption>
      <div aria-hidden="true">
        <div className="chart-max">{num(max)}</div>
        <div className="chart-plot" onMouseLeave={() => setActive(null)}>
          {data.map((d, i) => (
            <div key={d.label} className="chart-col" data-label={d.label} onMouseEnter={() => setActive(i)}>
              <div className="chart-bar" style={{ height: `${(d.value / max) * 100}%` }} />
              {active === i && <div className="chart-tip">{format(d.label)}: {num(d.value)}</div>}
            </div>
          ))}
        </div>
        <div className="chart-axis">
          {data.map((d, i) => <span key={d.label}>{(data.length - 1 - i) % every === 0 ? format(d.label) : ''}</span>)}
        </div>
      </div>
      {/* A table ignores the 1px height of .visually-hidden and would stretch the page: clip it inside a block. */}
      <div className="visually-hidden">
        <table>
          <caption>{label}</caption>
          <tbody>
            {data.map((d) => (
              <tr key={d.label}><th scope="row">{format(d.label)}</th><td>{num(d.value)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

/** Previous / next buttons for a list shown in pages; hidden when everything fits in one. */
export function Pager({ page, pages, onPage, label }: { page: number; pages: number; onPage: (page: number) => void; label: string }) {
  if (pages <= 1) return null;
  return (
    <nav className="pager" aria-label={label}>
      <button type="button" className="btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <IconChevronLeft size={16} aria-hidden="true" />Mais recentes
      </button>
      <span className="muted">Página {page} de {pages}</span>
      <button type="button" className="btn" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Mais antigos<IconChevronRight size={16} aria-hidden="true" />
      </button>
    </nav>
  );
}
