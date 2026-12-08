import { Contact, Transaction } from '../types';
import { cleanUsername, isFriendContact, isLocalContact } from './debtMatching';

export interface AvatarColorOption {
  id: string;
  name: string;
  labelAr: string;
  labelEn: string;
  bg: string;
  aliases: string[];
}

export const DEFAULT_AVATAR_COLOR = 'from-emerald-500 to-teal-600';

/**
 * Single unified, deduplicated avatar color palette shared across:
 * - Profile customization (AccountSecurityView)
 * - Add Contact modal (AddContactModal)
 * - Edit Contact modal (EditContactModal)
 *
 * Every swatch has a visually distinct hue/contrast with zero duplicates,
 * while `aliases` keeps legacy solid/gradient color strings selectable.
 */
export const UNIFIED_AVATAR_COLORS: AvatarColorOption[] = [
  {
    id: 'emerald',
    name: 'Emerald',
    labelAr: 'أخضر زمردي',
    labelEn: 'Emerald Green',
    bg: 'from-emerald-500 to-teal-600',
    aliases: ['bg-emerald-600', 'bg-emerald-500', 'from-emerald-600 to-teal-700'],
  },
  {
    id: 'teal',
    name: 'Teal',
    labelAr: 'فيروزي داكن',
    labelEn: 'Dark Teal',
    bg: 'from-teal-700 to-cyan-900',
    aliases: [
      'bg-teal-600',
      'bg-teal-500',
      'from-teal-600 to-cyan-700',
      'from-teal-500 to-cyan-600',
      'from-teal-400 to-emerald-600',
      'from-teal-500 to-emerald-600',
    ],
  },
  {
    id: 'cyan',
    name: 'Cyan',
    labelAr: 'سماوي',
    labelEn: 'Cyan',
    bg: 'from-cyan-500 to-sky-600',
    aliases: ['bg-cyan-600', 'bg-cyan-500', 'bg-sky-600', 'bg-sky-500', 'from-cyan-500 to-blue-600'],
  },
  {
    id: 'blue',
    name: 'Blue',
    labelAr: 'أزرق',
    labelEn: 'Blue',
    bg: 'from-blue-500 to-indigo-600',
    aliases: ['bg-blue-600', 'bg-blue-500', 'from-blue-600 to-indigo-700'],
  },
  {
    id: 'indigo',
    name: 'Indigo',
    labelAr: 'نيلي داكن',
    labelEn: 'Deep Indigo',
    bg: 'from-indigo-700 to-slate-900',
    aliases: ['bg-indigo-600', 'bg-indigo-500', 'from-indigo-600 to-slate-800'],
  },
  {
    id: 'violet',
    name: 'Violet',
    labelAr: 'بنفسجي',
    labelEn: 'Violet',
    bg: 'from-violet-500 to-purple-600',
    aliases: [
      'bg-violet-600',
      'bg-violet-500',
      'bg-purple-600',
      'bg-purple-500',
      'from-purple-500 to-indigo-600',
      'from-violet-500 to-purple-700',
    ],
  },
  {
    id: 'rose',
    name: 'Rose',
    labelAr: 'وردي',
    labelEn: 'Rose',
    bg: 'from-rose-500 to-pink-600',
    aliases: ['bg-rose-600', 'bg-rose-500', 'bg-pink-600', 'bg-pink-500'],
  },
  {
    id: 'orange',
    name: 'Orange',
    labelAr: 'برتقالي محمر',
    labelEn: 'Reddish Orange',
    bg: 'from-orange-600 to-red-700',
    aliases: ['bg-orange-600', 'bg-orange-500', 'bg-red-600', 'bg-red-500', 'from-orange-500 to-red-600'],
  },
  {
    id: 'amber',
    name: 'Amber',
    labelAr: 'ذهبي كهرماني',
    labelEn: 'Golden Amber',
    bg: 'from-amber-500 to-orange-600',
    aliases: ['bg-amber-600', 'bg-amber-500'],
  },
];

export function normalizeAvatarColorToken(color?: string): string {
  return (color || '')
    .trim()
    .replace(/\bbg-gradient-to-[a-z]{1,2}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isAvatarColorSelected(
  currentColor: string | undefined,
  option: AvatarColorOption
): boolean {
  const normalized = normalizeAvatarColorToken(currentColor);
  if (!normalized) return false;
  if (option.bg === normalized) return true;
  return option.aliases.includes(normalized);
}

export function getAvatarBgClass(
  color?: string,
  fallback: string = DEFAULT_AVATAR_COLOR
): string {
  const candidate = (color || '').trim() || (fallback || DEFAULT_AVATAR_COLOR).trim();
  if (!candidate) {
    return `bg-gradient-to-br ${DEFAULT_AVATAR_COLOR}`;
  }
  if (candidate.includes('bg-gradient-')) {
    return candidate;
  }
  if (candidate.includes('from-')) {
    return `bg-gradient-to-br ${candidate}`;
  }
  return candidate;
}

const AVATAR_BORDER_MAP: Record<string, string> = {
  emerald: 'border-emerald-500/80 hover:border-emerald-400',
  teal: 'border-teal-600/80 hover:border-teal-500',
  cyan: 'border-cyan-500/80 hover:border-cyan-400',
  blue: 'border-blue-500/80 hover:border-blue-400',
  indigo: 'border-indigo-500/80 hover:border-indigo-400',
  violet: 'border-violet-500/80 hover:border-violet-400',
  rose: 'border-rose-500/80 hover:border-rose-400',
  orange: 'border-orange-500/80 hover:border-orange-400',
  amber: 'border-amber-500/80 hover:border-amber-400',
};

export function getAvatarBorderClass(
  color?: string,
  fallback: string = DEFAULT_AVATAR_COLOR
): string {
  const candidate = normalizeAvatarColorToken(color) || normalizeAvatarColorToken(fallback);
  const matched = UNIFIED_AVATAR_COLORS.find(
    (opt) => opt.bg === candidate || opt.aliases.includes(candidate)
  );
  if (matched && AVATAR_BORDER_MAP[matched.id]) {
    return AVATAR_BORDER_MAP[matched.id];
  }
  const colorTokenMatch = candidate.match(/\b(?:from|bg)-(emerald|teal|cyan|sky|blue|indigo|violet|purple|rose|pink|orange|red|amber|yellow)-/);
  if (colorTokenMatch) {
    const hue = colorTokenMatch[1];
    if (hue === 'sky') return AVATAR_BORDER_MAP.cyan;
    if (hue === 'purple') return AVATAR_BORDER_MAP.violet;
    if (hue === 'pink') return AVATAR_BORDER_MAP.rose;
    if (hue === 'red') return AVATAR_BORDER_MAP.orange;
    if (hue === 'yellow') return AVATAR_BORDER_MAP.amber;
    if (AVATAR_BORDER_MAP[hue]) return AVATAR_BORDER_MAP[hue];
  }
  return AVATAR_BORDER_MAP.emerald;
}

export type ProfileLookupFn = (
  username: string
) => { avatarColor?: string; avatarImage?: string } | null;

export interface ResolvedAvatar {
  avatarImage?: string;
  avatarColor?: string;
  initial: string;
  contact?: Contact | null;
}

export interface ResolvedTransactionAvatar extends ResolvedAvatar {
  isRequest: boolean;
  isGenericCashflow: boolean;
}

const GENERIC_CASHFLOW_CONTACT_NAMES = new Set([
  'عوائد نقدية',
  'مصاريف نقدية',
  'cash income',
  'direct expense',
]);

export function resolveContactAvatar(
  contact: Contact | null | undefined,
  getProfile?: ProfileLookupFn
): ResolvedAvatar {
  if (!contact) {
    return { initial: '?' };
  }
  const isFriend = isFriendContact(contact);
  const profKey = contact.username || contact.name;
  const shouldLookupProfile = Boolean(profKey && getProfile && isFriend);
  const prof = shouldLookupProfile && profKey ? getProfile!(profKey) : null;

  const avatarImage = contact.avatarImage === '' ? undefined : (contact.avatarImage || prof?.avatarImage);
  const avatarColor =
    (contact.customColorSet ? contact.avatarColor : undefined) ||
    contact.avatarColor ||
    prof?.avatarColor;

  const displayName = String(contact.name || contact.username || '').trim();
  const initial = (displayName.replace(/^@+/, '').charAt(0) || displayName.charAt(0) || '?').toUpperCase();

  return {
    avatarImage: avatarImage || undefined,
    avatarColor: avatarColor || undefined,
    initial,
    contact,
  };
}

export function resolveTransactionAvatar(
  tx: Transaction,
  contacts: Contact[] = [],
  currentUsername?: string | null,
  getProfile?: ProfileLookupFn
): ResolvedTransactionAvatar {
  if (tx.isDeletedPeerSnapshot) {
    return {
      avatarImage: undefined,
      avatarColor: 'from-slate-500 to-slate-600',
      initial: '؟',
      contact: null,
      isRequest: true,
      isGenericCashflow: false,
    };
  }

  const isRequest = Boolean(
    tx.isRequestCashflow ||
      (!tx.isDirectDebt &&
        !tx.isDirectCashflow &&
        (tx.targetUsername || tx.senderUsername || tx.status === 'PENDING_APPROVAL'))
  );

  const list = Array.isArray(contacts) ? contacts : [];
  const rawContactName = String(tx.contactName || '').trim();
  const cleanTxContactName = cleanUsername(rawContactName);
  const isMirror = Boolean(tx.id && tx.id.startsWith('tx_mirror_'));

  if (isRequest) {
    const myClean = cleanUsername(currentUsername);
    const senderClean = cleanUsername(tx.senderUsername);
    const targetClean = cleanUsername(tx.targetUsername);

    let peerClean = '';
    if (myClean) {
      if (senderClean === myClean && targetClean && targetClean !== myClean) {
        peerClean = targetClean;
      } else if (targetClean === myClean && senderClean && senderClean !== myClean) {
        peerClean = senderClean;
      } else if (isMirror && senderClean && senderClean !== myClean) {
        peerClean = senderClean;
      } else {
        peerClean =
          (targetClean && targetClean !== myClean ? targetClean : '') ||
          (senderClean && senderClean !== myClean ? senderClean : '') ||
          cleanTxContactName;
      }
    } else {
      peerClean = (isMirror && senderClean ? senderClean : '') || targetClean || senderClean || cleanTxContactName;
    }

    const txCId = String(tx.contactId || '').trim().toLowerCase();
    const matchedContact =
      list.find(
        (c) =>
          c &&
          isFriendContact(c) &&
          ((peerClean &&
            (cleanUsername(c.username) === peerClean ||
              cleanUsername(c.name) === peerClean ||
              String(c.id || '').trim().toLowerCase() === `c-online-${peerClean}`)) ||
            (!isMirror && txCId && String(c.id || '').trim().toLowerCase() === txCId))
      ) ||
      list.find(
        (c) =>
          c &&
          ((peerClean &&
            (cleanUsername(c.username) === peerClean ||
              String(c.id || '').trim().toLowerCase() === `c-online-${peerClean}`)) ||
            (!isMirror && txCId && String(c.id || '').trim().toLowerCase() === txCId))
      ) ||
      null;

    if (matchedContact) {
      const res = resolveContactAvatar(matchedContact, getProfile);
      return {
        ...res,
        avatarColor: res.avatarColor || DEFAULT_AVATAR_COLOR,
        isRequest: true,
        isGenericCashflow: false,
      };
    }

    const prof =
      !tx.isFormerFriendTx
        ? (peerClean && getProfile ? getProfile(peerClean) : null) ||
          (rawContactName && getProfile ? getProfile(rawContactName) : null)
        : (peerClean && getProfile ? getProfile(peerClean) : null);
    const displayFallback = rawContactName || peerClean || '?';
    const initial = (displayFallback.replace(/^@+/, '').charAt(0) || displayFallback.charAt(0) || '?').toUpperCase();

    return {
      avatarImage: prof?.avatarImage || undefined,
      avatarColor: prof?.avatarColor || DEFAULT_AVATAR_COLOR,
      initial,
      contact: null,
      isRequest: true,
      isGenericCashflow: false,
    };
  }

  // Direct transaction (Direct Debt or Direct Cashflow)
  const txCId = String(tx.contactId || '').trim().toLowerCase();
  const matchedContact =
    (txCId
      ? list.find((c) => c && String(c.id || '').trim().toLowerCase() === txCId)
      : undefined) ||
    (cleanTxContactName
      ? list.find((c) => c && isLocalContact(c) && cleanUsername(c.name) === cleanTxContactName)
      : undefined) ||
    null;

  const isCashflowTx = Boolean(tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE');
  const isGenericName = GENERIC_CASHFLOW_CONTACT_NAMES.has(rawContactName.toLowerCase());

  if (matchedContact) {
    const res = resolveContactAvatar(matchedContact, getProfile);
    const isGenericCashflow = Boolean(
      isCashflowTx && isGenericName && !res.avatarImage && !matchedContact.customColorSet
    );
    return {
      ...res,
      avatarColor: res.avatarColor || DEFAULT_AVATAR_COLOR,
      isRequest: false,
      isGenericCashflow,
    };
  }

  const initial = (rawContactName.replace(/^@+/, '').charAt(0) || rawContactName.charAt(0) || '?').toUpperCase();
  const isGenericCashflow = Boolean(isCashflowTx && isGenericName);

  return {
    avatarImage: undefined,
    avatarColor: DEFAULT_AVATAR_COLOR,
    initial,
    contact: null,
    isRequest: false,
    isGenericCashflow,
  };
}

