import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  UNIFIED_AVATAR_COLORS,
  DEFAULT_AVATAR_COLOR,
  isAvatarColorSelected,
  getAvatarBgClass,
  normalizeAvatarColorToken,
  resolveContactAvatar,
  resolveTransactionAvatar,
} from '../src/utils/avatarColors';
import { AddContactModal } from '../src/components/AddContactModal';
import { EditContactModal } from '../src/components/EditContactModal';
import { AccountSecurityView } from '../src/components/AccountSecurityView';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { ArchiveView } from '../src/components/ArchiveView';
import { PendingOnlineBanner } from '../src/components/PendingOnlineBanner';
import { storageService } from '../src/services/storageService';
import { Contact, Transaction, UserAccount } from '../src/types';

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

  it('ensures all 3 color picker components render every UNIFIED_AVATAR_COLORS swatch in live UI', () => {
    const sampleAccount: UserAccount = {
      id: 'acc_avatar_test',
      name: 'Avatar Tester',
      avatarColor: DEFAULT_AVATAR_COLOR,
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
    };
    const sampleContact: Contact = {
      id: 'c-online-local-av1',
      name: 'Av Peer',
      avatarColor: DEFAULT_AVATAR_COLOR,
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    };

    const addHtml = renderToStaticMarkup(
      React.createElement(AddContactModal, {
        isOpen: true,
        onClose: () => {},
        onAddContact: () => {},
        lang: 'ar',
      })
    );
    const editHtml = renderToStaticMarkup(
      React.createElement(EditContactModal, {
        isOpen: true,
        contact: sampleContact,
        onClose: () => {},
        onSaveContact: () => {},
        lang: 'ar',
      })
    );
    const securityHtml = renderToStaticMarkup(
      React.createElement(AccountSecurityView, {
        authUser: {
          id: 'acc_avatar_test',
          username: 'av_tester',
          email: 'av@example.com',
          name: 'Avatar Tester',
          emailVerified: true,
          createdAt: new Date().toISOString(),
        },
        accounts: [sampleAccount],
        activeAccount: sampleAccount,
        onUpdateAccount: () => {},
        onSwitchAccount: () => {},
        onDeleteAccount: () => {},
        security: { isEnabled: false, method: 'none', biometricsEnabled: false, hideBalances: false },
        onSaveSecurity: () => {},
        onLogout: () => {},
        contacts: [sampleContact],
        transactions: [],
        walletCash: 0,
        onShowToast: () => {},
        lang: 'ar',
        initialEditingProfile: true,
      })
    );

    for (const html of [addHtml, editHtml, securityHtml]) {
      for (const option of UNIFIED_AVATAR_COLORS) {
        expect(html).toContain(option.bg);
        expect(html).toContain(option.labelAr);
      }
    }
  });

  it('resolves direct, request, mirrored request, cashflow, and archived contact avatars consistently', () => {
    const nowIso = new Date().toISOString();
    const localContactWithColor: Contact = {
      id: 'c-online-local-1',
      name: 'أحمد المحلي',
      avatarColor: 'from-rose-500 to-pink-600',
      customColorSet: true,
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const localContactWithImage: Contact = {
      id: 'c-online-local-2',
      name: 'خالد',
      avatarColor: 'from-blue-500 to-indigo-600',
      avatarImage: 'data:image/png;base64,KHALID_IMG',
      customColorSet: true,
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const archivedFriendWithoutInlineAvatar: Contact = {
      id: 'c-online-sara',
      name: '@sara',
      username: 'sara',
      isFriend: true,
      isArchived: true,
      avatarColor: '',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    const getProfile = (u: string) => {
      const clean = u.replace(/^@+/, '').toLowerCase();
      if (clean === 'sara') {
        return { avatarColor: 'from-violet-500 to-purple-600', avatarImage: 'data:image/png;base64,SARA_IMG' };
      }
      if (clean === 'أحمد المحلي') {
        return { avatarColor: 'from-amber-500 to-orange-600', avatarImage: 'data:image/png;base64,COLLIDING_IMG' };
      }
      return null;
    };

    // 1. Local contact with customColorSet must NOT leak colliding profile image/color
    const resolvedLocal = resolveContactAvatar(localContactWithColor, getProfile);
    expect(resolvedLocal.avatarColor).toBe('from-rose-500 to-pink-600');
    expect(resolvedLocal.avatarImage).toBeUndefined();
    expect(resolvedLocal.initial).toBe('أ');

    // 2. Archived friend without inline avatar fields falls back to user profile cache
    const resolvedFriend = resolveContactAvatar(archivedFriendWithoutInlineAvatar, getProfile);
    expect(resolvedFriend.avatarColor).toBe('from-violet-500 to-purple-600');
    expect(resolvedFriend.avatarImage).toBe('data:image/png;base64,SARA_IMG');
    expect(resolvedFriend.initial).toBe('S');

    const contacts = [localContactWithColor, localContactWithImage, archivedFriendWithoutInlineAvatar];

    // 3. Direct Debt linked by contactId resolves contact color & image
    const directDebtTx: Transaction = {
      id: 'tx-direct-debt-1',
      contactId: 'c-online-local-1',
      contactName: 'أحمد المحلي',
      note: 'دين مباشر',
      signedAmount: -50,
      category: 'دين',
      date: nowIso,
      isDirectDebt: true,
    };
    const resDirectDebt = resolveTransactionAvatar(directDebtTx, contacts, 'me', getProfile);
    expect(resDirectDebt.isRequest).toBe(false);
    expect(resDirectDebt.isGenericCashflow).toBe(false);
    expect(resDirectDebt.avatarColor).toBe('from-rose-500 to-pink-600');
    expect(resDirectDebt.avatarImage).toBeUndefined();

    // 4. Direct Cashflow linked to a contact resolves contact image/color and is NOT generic
    const directContactCashflowTx: Transaction = {
      id: 'tx-direct-cf-contact',
      contactId: 'c-online-local-2',
      contactName: 'خالد',
      note: 'مصروف مباشر',
      signedAmount: -25,
      category: 'أخرى',
      date: nowIso,
      isDirectCashflow: true,
      flowType: 'EXPENSE',
    };
    const resDirectContactCf = resolveTransactionAvatar(directContactCashflowTx, contacts, 'me', getProfile);
    expect(resDirectContactCf.isRequest).toBe(false);
    expect(resDirectContactCf.isGenericCashflow).toBe(false);
    expect(resDirectContactCf.avatarImage).toBe('data:image/png;base64,KHALID_IMG');
    expect(resDirectContactCf.avatarColor).toBe('from-blue-500 to-indigo-600');

    // 5. Generic unlinked Direct Cashflow keeps generic icon mode
    const genericDirectCfTx: Transaction = {
      id: 'tx-direct-cf-generic',
      contactId: 'c-cash-1',
      contactName: 'عوائد نقدية',
      note: 'عائد',
      signedAmount: 100,
      category: 'عائد',
      date: nowIso,
      isDirectCashflow: true,
      flowType: 'INCOME',
    };
    const resGenericCf = resolveTransactionAvatar(genericDirectCfTx, contacts, 'me', getProfile);
    expect(resGenericCf.isRequest).toBe(false);
    expect(resGenericCf.isGenericCashflow).toBe(true);

    // 6. Mirrored Request transaction (where tx.contactId carries sender's c-online-<me>) resolves true peer (@sara)
    const mirroredRequestTx: Transaction = {
      id: 'tx_mirror_12345',
      contactId: 'c-online-me',
      contactName: '@sara',
      senderUsername: 'sara',
      targetUsername: 'me',
      note: 'طلب دين',
      signedAmount: 40,
      category: 'دين',
      date: nowIso,
    };
    const resMirror = resolveTransactionAvatar(mirroredRequestTx, contacts, 'me', getProfile);
    expect(resMirror.isRequest).toBe(true);
    expect(resMirror.isGenericCashflow).toBe(false);
    expect(resMirror.avatarColor).toBe('from-violet-500 to-purple-600');
    expect(resMirror.avatarImage).toBe('data:image/png;base64,SARA_IMG');

    // 7. Request Cashflow transaction resolves peer avatar (not generic cashflow icon)
    const requestCashflowTx: Transaction = {
      id: 'tx-req-cf-1',
      contactId: 'c-online-sara',
      contactName: '@sara',
      senderUsername: 'me',
      targetUsername: 'sara',
      note: 'مصروف بأجل',
      signedAmount: -30,
      category: 'فواتير',
      date: nowIso,
      isRequestCashflow: true,
      flowType: 'EXPENSE',
    };
    const resReqCf = resolveTransactionAvatar(requestCashflowTx, contacts, 'me', getProfile);
    expect(resReqCf.isRequest).toBe(true);
    expect(resReqCf.isGenericCashflow).toBe(false);
    expect(resReqCf.avatarColor).toBe('from-violet-500 to-purple-600');
    expect(resReqCf.avatarImage).toBe('data:image/png;base64,SARA_IMG');
  });

  it('wires avatar resolution into Transaction Log, Requests Banner, and ArchiveView UI renders', () => {
    const store: Record<string, string> = {};
    if (typeof (global as any).localStorage === 'undefined') {
      (global as any).localStorage = {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => { store[k] = String(v); },
        removeItem: (k: string) => { delete store[k]; },
        clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
        key: (i: number) => Object.keys(store)[i] ?? null,
        get length() { return Object.keys(store).length; },
      };
    }
    storageService.saveUserProfile({
      username: 'sara',
      avatarColor: 'from-violet-500 to-purple-600',
      avatarImage: 'data:image/png;base64,SARA_UI_IMG',
    });

    const nowIso = new Date().toISOString();
    const archivedSara: Contact = {
      id: 'c-online-sara',
      name: '@sara',
      username: 'sara',
      isFriend: true,
      isArchived: true,
      avatarColor: '',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const pendingSaraTx: Transaction = {
      id: 'tx_mirror_ui_sara',
      contactId: 'c-online-me',
      contactName: '@sara',
      senderUsername: 'sara',
      targetUsername: 'me',
      note: 'طلب اختباري',
      signedAmount: 45,
      originalAmount: 45,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      date: nowIso,
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
    };

    const archiveHtml = renderToStaticMarkup(
      React.createElement(ArchiveView, {
        archivedContacts: [archivedSara],
        transactions: [],
        currencyCode: 'USD',
        lang: 'ar',
        onRestoreContact: () => {},
        currentUsername: 'me',
      })
    );
    expect(archiveHtml).toContain('data:image/png;base64,SARA_UI_IMG');

    const bannerHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [pendingSaraTx],
        contacts: [archivedSara],
        authUser: {
          id: 'u_me',
          username: 'me',
          email: 'me@example.com',
          name: 'Me',
          emailVerified: true,
          createdAt: nowIso,
        },
        currencyCode: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
      })
    );
    expect(bannerHtml).toContain('data:image/png;base64,SARA_UI_IMG');

    const unifiedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [{ ...pendingSaraTx, status: 'CONFIRMED' }],
        contacts: [archivedSara],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'me',
        activeSyncMode: 'ONLINE',
      })
    );
    expect(unifiedHtml).toContain('data:image/png;base64,SARA_UI_IMG');
  });
});
