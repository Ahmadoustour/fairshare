import fs from 'fs';
import path from 'path';
import {
  UNIFIED_AVATAR_COLORS,
  DEFAULT_AVATAR_COLOR,
  isAvatarColorSelected,
  getAvatarBgClass,
  normalizeAvatarColorToken,
} from '../src/utils/avatarColors';

describe('Unified Avatar Color Palette & Rendering Consistency', () => {
  it('contains zero duplicate IDs, names, labels, bg values, or aliases', () => {
    expect(UNIFIED_AVATAR_COLORS.length).toBeGreaterThanOrEqual(8);

    const ids = UNIFIED_AVATAR_COLORS.map((c) => c.id);
    const names = UNIFIED_AVATAR_COLORS.map((c) => c.name);
    const labelsAr = UNIFIED_AVATAR_COLORS.map((c) => c.labelAr);
    const labelsEn = UNIFIED_AVATAR_COLORS.map((c) => c.labelEn);
    const bgs = UNIFIED_AVATAR_COLORS.map((c) => c.bg);

    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(labelsAr).size).toBe(labelsAr.length);
    expect(new Set(labelsEn).size).toBe(labelsEn.length);
    expect(new Set(bgs).size).toBe(bgs.length);

    // Every bg and alias across the entire palette must be mutually disjoint
    const seenTokens = new Set<string>();
    for (const option of UNIFIED_AVATAR_COLORS) {
      const tokens = [option.bg, ...option.aliases];
      for (const tok of tokens) {
        expect(tok.trim().length).toBeGreaterThan(0);
        expect(seenTokens.has(tok)).toBe(false);
        seenTokens.add(tok);
      }
    }

    expect(bgs).toContain(DEFAULT_AVATAR_COLOR);
  });

  it('matches every canonical color and legacy alias to at most one swatch', () => {
    for (const option of UNIFIED_AVATAR_COLORS) {
      const matchedCanonical = UNIFIED_AVATAR_COLORS.filter((o) =>
        isAvatarColorSelected(option.bg, o)
      );
      expect(matchedCanonical).toHaveLength(1);
      expect(matchedCanonical[0].id).toBe(option.id);

      const matchedWithPrefix = UNIFIED_AVATAR_COLORS.filter((o) =>
        isAvatarColorSelected(`bg-gradient-to-br ${option.bg}`, o)
      );
      expect(matchedWithPrefix).toHaveLength(1);
      expect(matchedWithPrefix[0].id).toBe(option.id);

      for (const alias of option.aliases) {
        const matchedAlias = UNIFIED_AVATAR_COLORS.filter((o) =>
          isAvatarColorSelected(alias, o)
        );
        expect(matchedAlias).toHaveLength(1);
        expect(matchedAlias[0].id).toBe(option.id);
      }
    }

    expect(normalizeAvatarColorToken('  bg-gradient-to-tr   from-blue-500 to-indigo-600 ')).toBe(
      'from-blue-500 to-indigo-600'
    );
    expect(isAvatarColorSelected('', UNIFIED_AVATAR_COLORS[0])).toBe(false);
    expect(isAvatarColorSelected(undefined, UNIFIED_AVATAR_COLORS[0])).toBe(false);
  });

  it('formats gradients and solid classes safely via getAvatarBgClass', () => {
    expect(getAvatarBgClass('from-emerald-500 to-teal-600')).toBe(
      'bg-gradient-to-br from-emerald-500 to-teal-600'
    );
    expect(getAvatarBgClass('bg-gradient-to-tr from-blue-500 to-indigo-600')).toBe(
      'bg-gradient-to-tr from-blue-500 to-indigo-600'
    );
    expect(getAvatarBgClass('bg-indigo-600')).toBe('bg-indigo-600');
    expect(getAvatarBgClass(undefined)).toBe(`bg-gradient-to-br ${DEFAULT_AVATAR_COLOR}`);
    expect(getAvatarBgClass('', 'bg-slate-500')).toBe('bg-slate-500');
    expect(getAvatarBgClass('   ', 'from-cyan-500 to-sky-600')).toBe(
      'bg-gradient-to-br from-cyan-500 to-sky-600'
    );
  });

  it('ensures all 3 color picker components import UNIFIED_AVATAR_COLORS with no local AVATAR_COLORS duplicates', () => {
    const pickerFiles = [
      'src/components/AccountSecurityView.tsx',
      'src/components/AddContactModal.tsx',
      'src/components/EditContactModal.tsx',
    ];
    for (const relPath of pickerFiles) {
      const fullPath = path.resolve(process.cwd(), relPath);
      const source = fs.readFileSync(fullPath, 'utf8');
      expect(source).toContain('UNIFIED_AVATAR_COLORS');
      expect(source).not.toMatch(/const\s+AVATAR_COLORS\s*=/);
    }
  });
});
