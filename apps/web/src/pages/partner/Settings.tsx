import { IconArrowsShuffle, IconRefresh, IconTransitionRight } from '@tabler/icons-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { errorMessage } from '../../messages';
import type { Transition } from '../../types';
import { ChoiceCards, Field, Notice, PageHeader, Panel } from '../../ui';
import { InstagramPanel } from './InstagramPanel';
import { YoutubePanel } from './YoutubePanel';

interface PartnerSettings {
  transition: Transition;
  transitionMs: number;
  refreshSeconds?: number;
  shuffle?: boolean;
}

/** How the establishment's TVs show the ads. TVs apply changes on their next look for new ads, without reloading. */
export function Settings() {
  const [transition, setTransition] = useState<Transition>('fade');
  const [transitionMs, setTransitionMs] = useState(600);
  const [refreshSeconds, setRefreshSeconds] = useState(300);
  const [shuffle, setShuffle] = useState(true);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ partner: PartnerSettings }>('/api/partner')
      .then((r) => {
        setTransition(r.partner.transition);
        setTransitionMs(r.partner.transitionMs);
        setRefreshSeconds(r.partner.refreshSeconds ?? 300);
        setShuffle(r.partner.shuffle ?? true);
      })
      .catch((e) => setMsg({ kind: 'error', text: errorMessage(e) }));
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('/api/partner/settings', { method: 'PATCH', body: { transition, transitionMs, refreshSeconds, shuffle } });
      setMsg({ kind: 'ok', text: 'Configurações salvas. As TVs aplicam na próxima busca por anúncios.' });
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Configurações" subtitle="Como as TVs do estabelecimento exibem os anúncios. Vale para todas as TVs." />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form onSubmit={save}>
        <Panel title="Transição entre anúncios" description="O efeito na troca de um anúncio para o próximo." icon={<IconTransitionRight size={18} />}>
          <div className="settings-stack">
            <ChoiceCards<Transition>
              legend="Efeito"
              name="transition"
              value={transition}
              onChange={setTransition}
              options={[
                { value: 'fade', label: 'Esmaecer', hint: 'Um anúncio some enquanto o outro aparece' },
                { value: 'slide', label: 'Deslizar', hint: 'O próximo entra pela lateral' },
                { value: 'cut', label: 'Corte seco', hint: 'Troca imediata, sem efeito' },
              ]}
            />
            <Field label="Duração">
              <select value={String(transitionMs)} onChange={(e) => setTransitionMs(Number(e.target.value))} disabled={transition === 'cut'}>
                <option value="300">0,3 s</option>
                <option value="600">0,6 s</option>
                <option value="1000">1 s</option>
                <option value="1500">1,5 s</option>
                <option value="2000">2 s</option>
              </select>
            </Field>
          </div>
        </Panel>
        <Panel
          title="Ordem dos anúncios"
          description="Em qualquer ordem, cada assinatura aparece na proporção do seu plano e nunca duas vezes seguidas."
          icon={<IconArrowsShuffle size={18} />}
        >
          <ChoiceCards
            legend="Ordem"
            name="order"
            value={shuffle ? 'shuffle' : 'same'}
            onChange={(v) => setShuffle(v === 'shuffle')}
            options={[
              { value: 'shuffle', label: 'Diferente em cada TV', hint: 'Recomendado: quem olha duas TVs não vê o mesmo anúncio ao mesmo tempo' },
              { value: 'same', label: 'Mesma ordem em todas', hint: 'Todas as TVs seguem a mesma sequência' },
            ]}
          />
        </Panel>
        <Panel title="Atualização" description="Assinaturas e mídias novas aparecem nas TVs dentro desse intervalo, sem recarregar." icon={<IconRefresh size={18} />}>
          <div className="settings-stack">
            <Field label="Buscar anúncios novos a cada">
              <select value={String(refreshSeconds)} onChange={(e) => setRefreshSeconds(Number(e.target.value))}>
                <option value="15">15 segundos (testes)</option>
                <option value="30">30 segundos</option>
                <option value="60">1 minuto</option>
                <option value="300">5 minutos (recomendado)</option>
              </select>
            </Field>
          </div>
        </Panel>
        <div className="save-bar">
          <button className="btn btn-primary" type="submit" disabled={busy}>Salvar</button>
        </div>
      </form>
      <YoutubePanel />
      <InstagramPanel />
    </>
  );
}
