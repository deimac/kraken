import { IconCircleCheckFilled, IconPhoto, IconVideo } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { FREQUENCY_LABEL, planPriceParts } from './format';
import type { FrequencyLevel, Plan } from './types';

const FREQUENCY_BARS: Record<FrequencyLevel, number> = { low: 1, medium: 2, high: 3 };

/** Three rising bars, filled up to the plan's frequency. */
function FrequencySignal({ level }: { level: FrequencyLevel }) {
  return (
    <span className="freq">
      <span className="freq-bars" aria-hidden="true">
        {[1, 2, 3].map((n) => <span key={n} className={n <= FREQUENCY_BARS[level] ? 'on' : ''} />)}
      </span>
      Frequência {FREQUENCY_LABEL[level].toLowerCase()}
    </span>
  );
}

export type PlanView = Partial<Pick<Plan, 'benefits'>> & Pick<Plan, 'name' | 'description' | 'frequencyLevel' | 'maxVideos' | 'maxImages' | 'maxVideoSeconds' | 'priceCents' | 'periodMonths'>;

/** A plan as advertisers see it: price, what it covers and how often it shows. Also the live preview of the editor. */
export function PlanCard({ plan: p, off, actions }: { plan: PlanView; off?: boolean; actions?: ReactNode }) {
  const price = planPriceParts(p.priceCents, p.periodMonths);
  return (
    <article className={`plan-card${off ? ' plan-off' : ''}`}>
      <div className="plan-top">
        <h3>{p.name || 'Nome do plano'}</h3>
        <FrequencySignal level={p.frequencyLevel} />
      </div>
      <div className="plan-price">
        <strong>{price.value}</strong>
        {price.period && <span>{price.period}</span>}
      </div>
      <ul className="plan-features">
        <li className={p.maxVideos > 0 ? '' : 'is-off'}>
          <IconVideo size={16} aria-hidden="true" />
          {p.maxVideos > 0 ? `${p.maxVideos} ${p.maxVideos === 1 ? 'vídeo' : 'vídeos'} de até ${p.maxVideoSeconds} s` : 'Sem vídeos'}
        </li>
        <li className={p.maxImages > 0 ? '' : 'is-off'}>
          <IconPhoto size={16} aria-hidden="true" />
          {p.maxImages > 0 ? `${p.maxImages} ${p.maxImages === 1 ? 'imagem' : 'imagens'}` : 'Sem imagens'}
        </li>
      </ul>
      {p.benefits && p.benefits.length > 0 && (
        <ul className="plan-benefits">
          {p.benefits.map((b, i) => (
            <li key={i}><IconCircleCheckFilled size={16} aria-hidden="true" />{b}</li>
          ))}
        </ul>
      )}
      {p.description && <p className="plan-desc">{p.description}</p>}
      {actions && <div className="plan-actions">{actions}</div>}
    </article>
  );
}
