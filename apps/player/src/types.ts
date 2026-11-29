export type Transition = 'fade' | 'slide' | 'cut';
export type Level = 'low' | 'medium' | 'high';

/** An HTML card the player draws itself (network campaigns). */
export type CardIcon = 'building' | 'bed' | 'location' | 'moon' | 'users' | 'star' | 'whatsapp' | 'instagram' | 'phone' | 'email' | 'calendar';
export interface CardIconText { icon: CardIcon | null; text: string }
export interface CardData {
  template: 'offer' | 'contact' | 'property' | 'slide';
  /** The photo (offer, property, slide: background; contact: logo) is at media.url. */
  hasImage: boolean;
  title: string;
  subtitle: string | null;
  lines: string[];
  price: { label: string; value: string; installments: string | null } | null;
  badge: string | null;
  /** The player draws a QR Code for this address. */
  qrUrl: string | null;
  footer: string | null;
  badges?: string[];
  corner?: string | null;
  heading?: { text: string | null; strong: string | null } | null;
  facts?: CardIconText[];
  meta?: CardIconText[];
  note?: string | null;
  contacts?: CardIconText[];
  qrLabel?: string | null;
}

export interface MediaRef {
  id: string;
  url: string;
  mediaType: 'image' | 'video' | 'card';
  mime: string;
  sha256: string;
  sizeBytes: number;
  durationMs: number | null;
  displaySeconds: number | null;
  /** TV-optimized copy (fragmented MP4 with the manifest's tvCodecs) and first-frame poster, when ready. */
  tvUrl?: string;
  posterUrl?: string;
  /** Only when mediaType is 'card'. */
  card?: CardData;
}

export interface Item {
  campaignId: string;
  kind: 'commercial' | 'institutional' | 'house' | 'network';
  name: string;
  frequencyLevel: Level;
  /** The partner's own media: play its pieces in this order regardless of the TV setting. */
  order?: 'sequence' | 'random' | null;
  /** Consecutive pieces of a campaign sharing a block play together, in one turn of the campaign. Absent/null: a block of one. */
  block?: string | null;
  media: MediaRef;
}

/** YouTube mode: the partner's playlists, with an ad break of `breakMaxItems` ads after every `breakEveryVideos` videos. */
export interface YoutubeConfig {
  playlists: string[];
  breakEveryVideos: number;
  breakMaxItems: number;
}

export interface Manifest {
  partner: { name: string; weights: Record<Level, number>; transition: Transition; transitionMs: number; refreshSeconds?: number; shuffle?: boolean };
  items: Item[];
  generatedAt: string;
  /** Server build; a change means a new player is available. */
  version?: string;
  /** Codecs shared by every tvUrl: lets the player append them into one MediaSource buffer. */
  tvCodecs?: string;
  youtube?: YoutubeConfig;
}
