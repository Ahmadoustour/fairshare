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
    labelEn: 'Emerald',
    bg: 'from-emerald-500 to-teal-600',
    aliases: ['bg-emerald-600', 'bg-emerald-500', 'from-emerald-600 to-teal-700'],
  },
  {
    id: 'teal',
    name: 'Teal',
    labelAr: 'فيروزي داكن',
    labelEn: 'Deep Teal',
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
    labelEn: 'Crimson Orange',
    bg: 'from-orange-600 to-red-700',
    aliases: ['bg-orange-600', 'bg-orange-500', 'bg-red-600', 'bg-red-500', 'from-orange-500 to-red-600'],
  },
  {
    id: 'amber',
    name: 'Amber',
    labelAr: 'ذهبي كهرماني',
    labelEn: 'Amber',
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
