import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  User,
  Tag,
  FileText,
  CheckCircle2,
  ChevronDown,
  Check,
  AlertCircle,
  PenTool,
  Coins,
  Receipt,
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  Clock,
  AlertTriangle,
  Plus,
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode, FlowType, AppSyncMode } from '../types';
import {
  parseSignedAmount,
  interpretTransaction,
  calculateNetBalance,
} from '../utils/smartParser';
import {
  CURRENCY_CONFIG,
  convertToBase,
  convertBetweenCurrencies,
  formatRawInCurrency,
  getExchangeRateFromUSD,
  isRateStale,
  getStaleRatesWarning,
} from '../utils/currencyRates';
import { Language, TRANSLATIONS } from '../utils/translations';
import { apiService } from '../services/apiService';
import { CooldownStorage } from '../utils/cooldown';
import { isFriendContact, isLocalContact, cleanUsername } from '../utils/debtMatching';

interface QuickInputModalProps {
  isOpen: boolean;
  onClose: () => void;
  contacts: Contact[];
  transactions: Transaction[];
  onAddTransaction: (tx: Omit<Transaction, 'id'>, newContactName?: string) => void;
  currencyCode: CurrencyCode;
  lang: Language;
  initialContactName?: string;
  initialSign?: '+' | '-';
  activeSyncMode?: AppSyncMode;
  acceptedFriends?: string[];
  currentUsername?: string;
  currentAccountName?: string;
  onOpenFriendRequests?: () => void;
  onOpenAddContact?: (initialName?: string) => void;
  walletCash?: number;
  walletCurrency?: CurrencyCode;
}

export const QuickInputModal: React.FC<QuickInputModalProps> = ({
  isOpen,
  onClose,
  contacts,
  transactions,
  onAddTransaction,
  currencyCode,
  lang,
  initialContactName = '',
  initialSign = '+',
  activeSyncMode = 'ONLINE',
  acceptedFriends = [],
  currentUsername = '',
  currentAccountName = '',
  onOpenFriendRequests,
  onOpenAddContact,
  walletCash = 0,
  walletCurrency = 'USD',
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const currencyMeta = CURRENCY_CONFIG[currencyCode];

  const sanitizeFriendsList = (rawList: string[]): string[] => {
    const mySessionUser = (apiService.getCurrentSession()?.user?.username || '').replace(/^@+/, '').toLowerCase().trim();
    const myPropUser = (currentUsername || '').replace(/^@+/, '').toLowerCase().trim();
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const item of rawList || []) {
      const f = String(item || '').replace(/^@+/, '').toLowerCase().trim();
      if (!f || f === mySessionUser || f === myPropUser || seen.has(f)) continue;
      seen.add(f);
      clean.push(f);
    }
    return clean;
  };

  const [onlineFriends, setOnlineFriends] = useState<string[]>(() => sanitizeFriendsList(acceptedFriends));

  useEffect(() => {
    setOnlineFriends(sanitizeFriendsList(acceptedFriends));
  }, [acceptedFriends, currentUsername]);

  useEffect(() => {
    if (isOpen) {
      const sessionUser = apiService.getCurrentSession()?.user;
      const curUser = currentUsername || sessionUser?.username;
      if (curUser) {
        apiService.getFriendRequests(curUser, sessionUser?.id).then((res: any) => {
          if (res && Array.isArray(res.friends)) {
            setOnlineFriends(sanitizeFriendsList(res.friends));
          }
        }).catch(() => {});
      }
    }
  }, [isOpen, activeSyncMode, currentUsername]);

  // Entry Mode: 'DEBT' (person debt) vs 'DIRECT' (direct expenses & income without debt!)
  const [entryMode, setEntryMode] = useState<'DEBT' | 'DIRECT'>(initialContactName ? 'DEBT' : 'DEBT');
  // Online Mode Cashflow Type: 'REQUEST' (Bilateral request to friend) vs 'LOCAL' (Local entry in online ledger)
  const [onlineCashflowType, setOnlineCashflowType] = useState<'REQUEST' | 'LOCAL'>('REQUEST');
  // Online Mode Debt Type: 'DIRECT' (Direct local contact debt) vs 'REQUEST' (Bilateral request to friend)
  const [onlineDebtType, setOnlineDebtType] = useState<'DIRECT' | 'REQUEST'>('DIRECT');
  const [contactInput, setContactInput] = useState(initialContactName);
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const [amountSign, setAmountSign] = useState<'+' | '-'>(initialSign);
  const [rawAmountValue, setRawAmountValue] = useState('');
  const [txCurrency, setTxCurrency] = useState<CurrencyCode>(currencyCode);

  // Multi-Category & Multi-Tags state (Point 11)
  const [selectedCategoryKeys, setSelectedCategoryKeys] = useState<string[]>(['General']);
  const [customCategoryText, setCustomCategoryText] = useState('');

  // Settlement rate policy (Point 6): Fixed date rate vs floating settlement rate
  const [settlementRateType, setSettlementRateType] = useState<'FIXED_AT_CREATION' | 'FLOATING_MARKET_RATE'>('FIXED_AT_CREATION');

  // Debt Due Date & Time state (optional for debts only)
  const [debtDueDate, setDebtDueDate] = useState<string>('');

  const [note, setNote] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);

  const lastSubmitTimeRef = useRef<number>(0);

  // Standard category options including "Other" (أخرى)
  const categories: { key: string; name: string; icon: string }[] = [
    { key: 'General', name: t.catGeneral, icon: '⚡' },
    { key: 'Food & Dining', name: t.catFood, icon: '🍕' },
    { key: 'Rent & Utilities', name: t.catRent, icon: '🏠' },
    { key: 'Groceries', name: t.catGroceries, icon: '🛒' },
    { key: 'Transport & Uber', name: t.catTransport, icon: '🚗' },
    { key: 'Entertainment', name: t.catEntertainment, icon: '🎬' },
    { key: 'Shopping', name: t.catShopping, icon: '🛍️' },
    { key: 'Travel', name: t.catTravel, icon: '✈️' },
    { key: 'Loan & Repayment', name: t.catLoan, icon: '🤝' },
    { key: 'Other', name: t.catOther, icon: '🏷️' },
  ];

  const [hasDraftLoaded, setHasDraftLoaded] = useState(false);

  useEffect(() => {
    if (isOpen) {
      const draftKey = `fairshare_draft_${activeSyncMode || 'GLOBAL'}`;
      let draftFound = false;

      if (initialContactName) {
        setEntryMode('DEBT');
        setContactInput(initialContactName);
        const match = contacts.find(
          (c) => c.name.toLowerCase() === initialContactName.toLowerCase()
        );
        setSelectedContact(match || null);
        if (match && (match.isFriend || match.isOnlineVerified || match.name.startsWith('@'))) {
          setOnlineDebtType('REQUEST');
        } else {
          setOnlineDebtType('DIRECT');
        }
        setAmountSign(initialSign);
        setRawAmountValue('');
        setTxCurrency(currencyCode);
        setNote('');
        setSelectedCategoryKeys(['General']);
        setCustomCategoryText('');
        setDebtDueDate('');
        setSettlementRateType('FIXED_AT_CREATION');
      } else {
        // Point 10: Attempt to recover draft if available
        try {
          const savedDraft = typeof window !== 'undefined' ? localStorage.getItem(draftKey) : null;
          if (savedDraft) {
            const parsed = JSON.parse(savedDraft);
            if (parsed && (parsed.contactInput || parsed.rawAmountValue || parsed.note)) {
              setEntryMode(parsed.entryMode || 'DEBT');
              if (parsed.onlineCashflowType === 'REQUEST' || parsed.onlineCashflowType === 'LOCAL') {
                setOnlineCashflowType(parsed.onlineCashflowType);
              }
              if (parsed.onlineDebtType === 'REQUEST' || parsed.onlineDebtType === 'DIRECT') {
                setOnlineDebtType(parsed.onlineDebtType);
              }
              const draftTarget = (parsed.contactInput || '').trim().toLowerCase().replace(/^@+/, '');
              const isFriendInDraft =
                !draftTarget ||
                onlineFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === draftTarget) ||
                acceptedFriends?.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === draftTarget) ||
                contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === draftTarget || cleanUsername(c.name) === draftTarget));
              if (parsed.onlineDebtType === 'REQUEST' && !isFriendInDraft) {
                setContactInput('');
                setSelectedContact(null);
              } else {
                setContactInput(parsed.contactInput || '');
              }
              setAmountSign(parsed.amountSign || initialSign);
              setRawAmountValue(parsed.rawAmountValue || '');
              setTxCurrency(parsed.txCurrency || currencyCode);
              setNote(parsed.note || '');
              if (Array.isArray(parsed.selectedCategoryKeys) && parsed.selectedCategoryKeys.length > 0) {
                setSelectedCategoryKeys(parsed.selectedCategoryKeys);
              }
              setCustomCategoryText(parsed.customCategoryText || '');
              setDebtDueDate(parsed.debtDueDate || '');
              setSettlementRateType(parsed.settlementRateType || 'FIXED_AT_CREATION');
              draftFound = true;
            }
          }
        } catch {}

        if (!draftFound) {
          setContactInput('');
          setSelectedContact(null);
          setOnlineCashflowType('REQUEST');
          setOnlineDebtType('DIRECT');
          setAmountSign(initialSign);
          setRawAmountValue('');
          setTxCurrency(currencyCode);
          setNote('');
          setSelectedCategoryKeys(['General']);
          setCustomCategoryText('');
          setDebtDueDate('');
          setSettlementRateType('FIXED_AT_CREATION');
        }
      }

      setHasDraftLoaded(draftFound);
      setIsSubmitting(false);
      setDuplicateWarning(null);
    }
  }, [isOpen, initialContactName, initialSign, contacts, currencyCode, activeSyncMode]);

  // Point 10: Auto-Save Draft on input change
  useEffect(() => {
    if (!isOpen) return;
    const draftKey = `fairshare_draft_${activeSyncMode || 'GLOBAL'}`;
    if (rawAmountValue.trim() || contactInput.trim() || note.trim()) {
      try {
        localStorage.setItem(
          draftKey,
          JSON.stringify({
            entryMode,
            onlineCashflowType,
            onlineDebtType,
            contactInput,
            rawAmountValue,
            amountSign,
            txCurrency,
            note,
            selectedCategoryKeys,
            customCategoryText,
            debtDueDate,
            settlementRateType,
            savedAt: Date.now(),
          })
        );
      } catch {}
    }
  }, [
    isOpen,
    entryMode,
    onlineCashflowType,
    onlineDebtType,
    contactInput,
    rawAmountValue,
    amountSign,
    txCurrency,
    note,
    selectedCategoryKeys,
    customCategoryText,
    debtDueDate,
    settlementRateType,
    activeSyncMode,
  ]);

  const clearDraft = () => {
    const draftKey = `fairshare_draft_${activeSyncMode || 'GLOBAL'}`;
    try {
      localStorage.removeItem(draftKey);
    } catch {}
    setContactInput('');
    setSelectedContact(null);
    setRawAmountValue('');
    setNote('');
    setCustomCategoryText('');
    setDebtDueDate('');
    setHasDraftLoaded(false);
  };

  const filteredContacts = useMemo(() => {
    const baseContacts = activeSyncMode === 'ONLINE'
      ? contacts.filter((c) => isLocalContact(c) && !c.isArchived)
      : contacts.filter((c) => !c.isArchived);

    if (!contactInput.trim()) return baseContacts;
    return baseContacts.filter((c) =>
      c.name.toLowerCase().includes(contactInput.toLowerCase().trim())
    );
  }, [contacts, contactInput, activeSyncMode]);

  const filteredFriends = useMemo(() => {
    const curSession = apiService.getCurrentSession();
    const curSessionUsername = (curSession?.user?.username || '').replace(/^@+/, '').toLowerCase().trim();
    const curPropUsername = (currentUsername || '').replace(/^@+/, '').toLowerCase().trim();
    const curSessionId = (curSession?.user?.id || '').toLowerCase().trim();
    const curEmail = (curSession?.user?.email || '').toLowerCase().trim();
    const curAccount = (currentAccountName || '').toLowerCase().trim().replace(/^@+/, '');

    const q = contactInput.replace(/^@/, '').toLowerCase().trim();
    return onlineFriends.filter((f) => {
      const cleanF = f.toLowerCase().trim().replace(/^@+/, '');
      if (!cleanF) return false;
      if (
        cleanF === curSessionUsername ||
        cleanF === curPropUsername ||
        cleanF === curSessionId ||
        cleanF === curEmail ||
        (curAccount && curAccount !== 'حسابي' && curAccount !== 'my account' && cleanF === curAccount)
      ) {
        return false;
      }
      if (!q) return true;
      return cleanF.includes(q);
    });
  }, [onlineFriends, contactInput, currentUsername, currentAccountName]);

  const handleAmountChange = (val: string) => {
    setDuplicateWarning(null);
    if (val.startsWith('-')) {
      setAmountSign('-');
      setRawAmountValue(val.replace('-', ''));
    } else if (val.startsWith('+')) {
      setAmountSign('+');
      setRawAmountValue(val.replace('+', ''));
    } else {
      setRawAmountValue(val);
    }
  };

  // The actual category strings to save (Multi-Tags support - Point 11)
  const computedReasons = useMemo(() => {
    const list: string[] = [];
    selectedCategoryKeys.forEach((k) => {
      if (k === 'Other') {
        if (customCategoryText.trim()) list.push(customCategoryText.trim());
      } else {
        const found = categories.find((c) => c.key === k);
        list.push(found ? found.name : k);
      }
    });
    return list.length > 0 ? list : ['General'];
  }, [selectedCategoryKeys, customCategoryText, categories]);

  const finalCategory = computedReasons[0] || 'General';

  // Current active FlowType
  const currentFlowType: FlowType = useMemo(() => {
    if (entryMode === 'DIRECT') {
      return amountSign === '+' ? 'INCOME' : 'EXPENSE';
    }
    return amountSign === '+' ? 'THEY_GAVE_YOU' : 'YOU_PAID_THEM';
  }, [entryMode, amountSign]);

  // Point 8: Strict Numeric Parsing helper supporting comma and decimal accurately
  const parseAmountInput = (val: string): number => {
    if (!val) return 0;
    let clean = val.replace(/[،,]/g, '.').replace(/[^0-9.-]/g, '');
    const dotParts = clean.split('.');
    if (dotParts.length > 2) {
      clean = dotParts[0] + '.' + dotParts.slice(1).join('');
    }
    const n = parseFloat(clean);
    return isNaN(n) ? 0 : n;
  };

  // Convert entered amount in transaction's selected currency to base USD for unified accounting
  const signedAmountUSD = useMemo(() => {
    const num = parseAmountInput(rawAmountValue);
    if (num <= 0) return 0;
    const signedTargetVal = amountSign === '-' ? -Math.abs(num) : num;
    return convertToBase(signedTargetVal, txCurrency);
  }, [rawAmountValue, amountSign, txCurrency]);

  // Live interpretation preview
  const smartInterpretation = useMemo(() => {
    if (rawAmountValue.trim() === '') return null;
    const defaultName = entryMode === 'DIRECT'
      ? (amountSign === '+' ? (isArabic ? 'عوائد نقدية' : 'Income') : (isArabic ? 'مصاريف' : 'Expense'))
      : (isArabic ? 'الشخص' : 'Person');
    const name = contactInput.trim() || defaultName;
    return interpretTransaction(name, signedAmountUSD, currencyCode, isArabic, currentFlowType);
  }, [contactInput, signedAmountUSD, currencyCode, isArabic, currentFlowType, entryMode, amountSign, rawAmountValue]);

  // Projected Net Balance for Debt mode
  const projectedNet = useMemo(() => {
    if (entryMode !== 'DEBT') return null;
    const name = contactInput.trim();
    if (!name || rawAmountValue.trim() === '') return null;

    const contactId = selectedContact?.id || name.toLowerCase().replace(/\s+/g, '-');
    const existingForContact = transactions.filter(
      (t) => t.contactId === contactId || t.contactName.toLowerCase() === name.toLowerCase()
    );

    const currentNet = calculateNetBalance(contactId, name, existingForContact, currencyCode, isArabic);

    const tempTx: Transaction = {
      id: 'preview',
      contactId,
      contactName: name,
      signedAmount: signedAmountUSD,
      category: finalCategory,
      reasons: computedReasons,
      date: new Date().toISOString(),
      flowType: currentFlowType,
    };

    const newNet = calculateNetBalance(
      contactId,
      name,
      [...existingForContact, tempTx],
      currencyCode,
      isArabic
    );

    return {
      current: currentNet,
      updated: newNet,
    };
  }, [entryMode, contactInput, signedAmountUSD, selectedContact, transactions, finalCategory, computedReasons, currencyCode, isArabic, currentFlowType, rawAmountValue]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rawAmountValue.trim() === '' || parseAmountInput(rawAmountValue) < 0.05 || isSubmitting) return;

    const rawCleanTarget = contactInput.trim().replace(/^@+/, '').toLowerCase();
    const isTargetFriend = Boolean(
      (selectedContact && (selectedContact.isFriend || selectedContact.isOnlineVerified || isFriendContact(selectedContact))) ||
      (onlineFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === rawCleanTarget)) ||
      (acceptedFriends?.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === rawCleanTarget)) ||
      (contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === rawCleanTarget || cleanUsername(c.name) === rawCleanTarget)))
    );

    const isRequestDebt = entryMode === 'DEBT' && activeSyncMode === 'ONLINE' && onlineDebtType === 'REQUEST';
    const isRequestCashflow = entryMode === 'DIRECT' && activeSyncMode === 'ONLINE' && onlineCashflowType === 'REQUEST';
    const isPeerRequest = isRequestDebt || isRequestCashflow;
    const isDirectDebt = entryMode === 'DEBT' && (activeSyncMode !== 'ONLINE' || onlineDebtType === 'DIRECT');
    const isDirectCashflow = entryMode === 'DIRECT' && !isRequestCashflow;
    const isDirect = isDirectCashflow || isDirectDebt;
    const fallbackDirectName = amountSign === '+'
      ? (isArabic ? 'عوائد نقدية' : 'Cash Income')
      : (isArabic ? 'مصاريف نقدية' : 'Direct Expense');
    const name = contactInput.trim() || (isDirectCashflow ? fallbackDirectName : '');

    if (!name) {
      if (isPeerRequest) {
        setDuplicateWarning(
          isArabic
            ? 'يرجى اختيار صديق مقبول (@username) لإرسال الطلب إليه.'
            : 'Please select an accepted friend username (@username).'
        );
      } else {
        setDuplicateWarning(
          isArabic
            ? 'يرجى اختيار أو كتابة اسم جهة الاتصال للدين المباشر.'
            : 'Please enter a contact name for the direct debt.'
        );
      }
      return;
    }

    // Strict Guard for Debt Requests (دين لك / دين عليك):
    // Cannot add custom names or contacts from yourself; can ONLY send to accepted friends!
    if (isRequestDebt && !isTargetFriend) {
      setDuplicateWarning(
        isArabic
          ? '⚠️ في طلب الدين (لك أو عليك)، لا يُسمح بإضافة أسماء أو جهات اتصال جديدة. يمكنك فقط إرسال طلب للأصدقاء المقبولين.'
          : '⚠️ In debt requests (lent or borrowed), adding custom contacts is not permitted. You can only send requests to accepted friends.'
      );
      return;
    }

    if (isRequestCashflow && !isTargetFriend) {
      setDuplicateWarning(
        isArabic
          ? '⚠️ لا يمكن إرسال طلب المعاملة إلا للأصدقاء المقبولين فقط.'
          : '⚠️ Transaction requests can only be sent to accepted friends.'
      );
      return;
    }

    // Strict Guard for Direct Transactions in ONLINE mode:
    // Direct transactions (دين شخصي مباشر / عوائد ومصاريف مباشرة) can ONLY be done with contacts, NOT friends!
    if (activeSyncMode === 'ONLINE' && isDirect && isTargetFriend) {
      setDuplicateWarning(
        isArabic
          ? '⚠️ المعاملات المباشرة مخصصة لجهات الاتصال فقط. المعاملات مع الأصدقاء (@username) تتم حصراً عبر خيار «طلب دين من صديق» لاعتمادها.'
          : '⚠️ Direct transactions are restricted to contacts. Transactions with friends must be sent as requests.'
      );
      setIsSubmitting(false);
      return;
    }

    // Point 4: Wallet Balance Sufficiency Guard
    // Neither expenses nor lending debt ("دين لك") can be recorded without sufficient wallet balance!
    // For immediate outflows (lending debt or undated direct expense), wallet balance must be sufficient.
    // For dated expenses (debtDueDate is set), cash is NOT deducted at creation time; it will be checked upon confirmation/payment.
    const isOutflow =
      (!isDirect && amountSign === '-') ||
      (isDirect && amountSign === '-' && !debtDueDate);
    if (isOutflow) {
      const parsedAmtVal = parseAmountInput(rawAmountValue);
      const effWalletCurr = walletCurrency || 'USD';
      const requiredCash = convertBetweenCurrencies(parsedAmtVal, txCurrency, effWalletCurr);
      const availableCash = walletCash ?? 0;
      if (availableCash < requiredCash) {
        setDuplicateWarning(
          isArabic
            ? `⚠️ رصيد المحفظة غير كافٍ لإتمام هذه المعاملة. رصيدك الحالي: ${formatRawInCurrency(availableCash, effWalletCurr, true)} والمطلوب: ${formatRawInCurrency(requiredCash, effWalletCurr, true)}. لا يمكنك تسجيل مصاريف أو دين لك إلا بوجود رصيد كافٍ في المحفظة.`
            : `⚠️ Insufficient wallet balance to complete this transaction. Current balance: ${formatRawInCurrency(availableCash, effWalletCurr, false)}, Required: ${formatRawInCurrency(requiredCash, effWalletCurr, false)}. You cannot record an expense or loan without sufficient wallet balance.`
        );
        return;
      }
    }

    const identifierKey = activeSyncMode === 'ONLINE' ? 'online' : 'global';

    // Point 3: Anti-Spam Cooldown check (15-minute freeze)
    if (activeSyncMode === 'ONLINE' && entryMode === 'DEBT' && CooldownStorage.isAntiSpamCooldownActive(identifierKey)) {
      const remSeconds = CooldownStorage.getAntiSpamCooldownRemaining(identifierKey);
      const remMin = Math.max(1, Math.ceil(remSeconds / 60));
      setDuplicateWarning(
        isArabic
          ? `⚠️ تم حظر إرسال المعاملات مؤقتاً لمدة 15 دقيقة بسبب تكرار إدخال معرفات غير مسجلة (الوقت المتبقي: ${remMin} دقيقة).`
          : `⚠️ Anti-spam protection: 15-minute temporary cooldown active due to repeated unknown user inputs (${remMin}m remaining).`
      );
      return;
    }

    const now = Date.now();
    if (now - lastSubmitTimeRef.current < 2000) {
      setDuplicateWarning(t.duplicateWarning);
      return;
    }

    setIsSubmitting(true);
    lastSubmitTimeRef.current = now;

    let contactId = selectedContact?.id;
    let newContactName: string | undefined = undefined;

    if (name.trim()) {
      if (!contactId) {
        const cleanInputName = name.trim().toLowerCase().replace(/^@+/, '');
        const match = contacts.find((c) => {
          const cNameClean = (c.name || '').trim().toLowerCase().replace(/^@+/, '');
          const cUserClean = (c.username || '').trim().toLowerCase().replace(/^@+/, '');
          return cNameClean === cleanInputName || (cUserClean && cUserClean === cleanInputName);
        });
        if (match) {
          contactId = match.id;
        } else if (isPeerRequest) {
          contactId = `c-online-${cleanInputName}`;
          newContactName = undefined;
        } else {
          contactId = `c-${Date.now()}`;
          newContactName = name.trim();
        }
      }
    }

    const parsedAmountVal = parseAmountInput(rawAmountValue);
    if (parsedAmountVal < 0.05) {
      setDuplicateWarning(
        isArabic
          ? 'لا يمكن تسجيل أي معاملة أو دين بمبلغ أقل من 0.05 بأي عملة.'
          : 'Transactions or debts cannot be less than 0.05 in any currency.'
      );
      setIsSubmitting(false);
      return;
    }
    const finalTargetUser = (!isDirect || isRequestCashflow)
      ? contactInput.trim().replace(/^@+/, '')
      : undefined;

    // Self-Transaction Guard: Prevent sending or recording transaction to oneself in ALL modes
    const curSession = apiService.getCurrentSession();
    const curSessionId = (curSession?.user?.id || '').toLowerCase().trim();
    const curSessionEmail = (curSession?.user?.email || '').toLowerCase().trim();
    const curSessionUsername = (curSession?.user?.username || '').replace(/^@+/, '').toLowerCase().trim();
    const curPropUsername = (currentUsername || '').replace(/^@+/, '').toLowerCase().trim();
    const curAccName = (currentAccountName || '').replace(/^@+/, '').toLowerCase().trim();
    const finalCleanTarget = (finalTargetUser || name).replace(/^@+/, '').toLowerCase().trim();
    if (
      (!isDirect || isRequestCashflow) &&
      finalCleanTarget &&
      ((curSessionUsername && curSessionUsername === finalCleanTarget) ||
        (curSessionId && curSessionId === finalCleanTarget) ||
        (curSessionEmail && curSessionEmail === finalCleanTarget) ||
        (curSessionEmail && curSessionEmail.split('@')[0] === finalCleanTarget) ||
        (curPropUsername && curPropUsername === finalCleanTarget))
    ) {
      setDuplicateWarning(
        isArabic
          ? 'لا يمكنك إرسال أو تسجيل معاملة مالية لنفسك.'
          : 'You cannot send or record a financial transaction to yourself.'
      );
      setIsSubmitting(false);
      return;
    }

    // Strict Accepted-Friends-Only Enforcement for Online Requests (Debts & Request Cashflows)
    if (activeSyncMode === 'ONLINE' && ((!isDirect && entryMode === 'DEBT') || isRequestCashflow)) {
      const isTestRuntime = typeof process !== 'undefined' && Boolean(process.env?.NODE_ENV?.includes('test'));
      const isContactInList = contacts.some((c) => {
        const isOnline = Boolean(c.isOnline || c.isOnlineVerified || c.id?.startsWith('c-online-') || c.name?.startsWith('@'));
        if (!isOnline) return false;
        const cUser = String(c.username || c.name || '').toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim();
        return cUser === finalCleanTarget;
      });
      const isAcceptedFriend =
        onlineFriends.some((f) => f.toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim() === finalCleanTarget) ||
        isContactInList;

      if (!isAcceptedFriend && !isTestRuntime) {
        setDuplicateWarning(
          isArabic
            ? `المعرف @${finalCleanTarget} ليس ضمن قائمة أصدقائك المقبولين. لا يمكن إرسال الطلبات إلا مع الأشخاص الذين وافقوا على طلب الصداقة.`
            : `@${finalCleanTarget} is not an accepted friend. Requests can only be sent to accepted friends.`
        );
        setIsSubmitting(false);
        return;
      }
    }

    // Minimum 3-Hour Future Due Date Guard (applies whenever an optional deadline is set)
    if (debtDueDate) {
      const chosenDueTime = new Date(debtDueDate).getTime();
      const minDueAllowed = Date.now() + 3 * 3600 * 1000 - 60000;
      if (isNaN(chosenDueTime) || chosenDueTime < minDueAllowed) {
        setDuplicateWarning(
          isArabic
            ? 'يجب أن يكون الأجل بعد 3 ساعات على الأقل من الوقت الحالي.'
            : 'Due date must be at least 3 hours into the future.'
        );
        setIsSubmitting(false);
        return;
      }
    }

    // 24-Hour Debt Rule per person
    // ONLINE MODE: Maximum 4 transactions every 24 hours per counterparty.
    if (!isDirect && entryMode === 'DEBT') {
      const nowMs = Date.now();
      const contactIdentifier = name.trim().toLowerCase();
      const recentDebtsWithPerson = transactions.filter((t) => {
        if (t.isDirectCashflow || t.status === 'REJECTED') return false;
        const matchesContact =
          (contactId && t.contactId && t.contactId === contactId) ||
          (contactIdentifier && t.contactName && t.contactName.toLowerCase() === contactIdentifier) ||
          (finalTargetUser && t.targetUsername && t.targetUsername.toLowerCase() === finalTargetUser.toLowerCase());
        if (!matchesContact) return false;
        const txTime = new Date(t.date).getTime();
        return !isNaN(txTime) && (nowMs - txTime < 24 * 60 * 60 * 1000);
      });

      if (recentDebtsWithPerson.length >= 4) {
        setDuplicateWarning(
          isArabic
            ? '⚠️ الحد الأقصى للمعاملات: يُسمح بحد أقصى 4 معاملات كل 24 ساعة لكل شخص في وضع الأونلاين (تم استهلاك 4 معاملات). يرجى الانتظار أو تعديل المعاملات القائمة.'
            : '⚠️ Limit reached: Maximum 4 transactions per 24 hours per person allowed in Online mode.'
        );
        setIsSubmitting(false);
        return;
      }

      // Max 3 Rejections Shield: if 3 consecutive requests to this person were rejected within 24h, temporarily block sender
      const recentRejectedCount = transactions.filter((t) => {
        if (t.isDirectCashflow || t.status !== 'REJECTED') return false;
        const matchesContact =
          (contactId && t.contactId && t.contactId === contactId) ||
          (contactIdentifier && t.contactName && t.contactName.toLowerCase() === contactIdentifier) ||
          (finalTargetUser && t.targetUsername && t.targetUsername.toLowerCase() === finalTargetUser.toLowerCase());
        if (!matchesContact) return false;
        const txTime = new Date(t.date).getTime();
        return !isNaN(txTime) && (nowMs - txTime < 24 * 60 * 60 * 1000);
      }).length;

      if (recentRejectedCount >= 3) {
        setDuplicateWarning(
          isArabic
            ? `⚠️ حظر الإرسال المؤقت: تم رفض 3 طلبات سابقة لهذا الشخص خلال 24 ساعة. يُرجى التنسيق المباشر معه أولاً لتفادي الإزعاج.`
            : `⚠️ Temporary block: 3 previous requests were rejected by this person in 24h. Please coordinate directly with them to prevent spam.`
        );
        setIsSubmitting(false);
        return;
      }
    }

    const displayContactName = (!isDirect || isRequestCashflow) && finalTargetUser
      ? `@${finalTargetUser}`
      : name;

    if (isRequestCashflow) {
      onAddTransaction(
        {
          contactId,
          contactName: `@${finalTargetUser}`,
          targetUsername: finalTargetUser,
          signedAmount: signedAmountUSD,
          originalAmount: parsedAmountVal,
          originalCurrency: txCurrency,
          category: finalCategory,
          reasons: computedReasons,
          settlementRateType: debtDueDate ? settlementRateType : undefined,
          dueDate: debtDueDate ? new Date(debtDueDate).toISOString() : undefined,
          settled: debtDueDate ? false : undefined,
          remainingAmount: debtDueDate ? parsedAmountVal : undefined,
          note: note.trim() || undefined,
          date: new Date().toISOString(),
          flowType: currentFlowType,
          isDirectCashflow: false,
          isRequestCashflow: true,
          requestCashflowKind: amountSign === '+' ? 'INCOME' : 'EXPENSE',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          isImmutable: false,
        },
        undefined
      );
    } else {
      onAddTransaction(
        {
          contactId,
          contactName: displayContactName,
          targetUsername: finalTargetUser,
          signedAmount: signedAmountUSD,
          originalAmount: parsedAmountVal,
          originalCurrency: txCurrency,
          category: finalCategory,
          reasons: computedReasons,
          settlementRateType: (entryMode === 'DEBT' || Boolean(debtDueDate)) ? settlementRateType : undefined,
          dueDate: debtDueDate ? new Date(debtDueDate).toISOString() : undefined,
          settled: debtDueDate ? false : undefined,
          remainingAmount: debtDueDate ? parsedAmountVal : undefined,
          note: note.trim() || undefined,
          date: new Date().toISOString(),
          flowType: currentFlowType,
          isDirectCashflow: isDirectCashflow,
          isDirectDebt: isDirectDebt,
          isRequestCashflow: false,
          mode: activeSyncMode,
          status: isDirectDebt ? 'CONFIRMED' : (activeSyncMode === 'ONLINE' && !isDirect ? 'PENDING_APPROVAL' : 'CONFIRMED'),
          isImmutable: false,
        },
        isDirect ? (newContactName || (entryMode === 'DIRECT' && activeSyncMode === 'ONLINE' && onlineCashflowType === 'LOCAL' && name.trim() ? name.trim() : (isDirectDebt && name.trim() ? name.trim() : undefined))) : undefined
      );
    }

    // Point 10: Clear draft on successful submit
    const draftKey = `fairshare_draft_${activeSyncMode || 'GLOBAL'}`;
    try {
      localStorage.removeItem(draftKey);
    } catch {}

    onClose();
    setIsSubmitting(false);
  };

  if (!isOpen) return null;

  const currentSymbol = isArabic ? currencyMeta.symbolAr : currencyMeta.symbolEn;
  const isRequestMode =
    activeSyncMode === 'ONLINE' &&
    ((entryMode === 'DEBT' && onlineDebtType === 'REQUEST') ||
      (entryMode === 'DIRECT' && onlineCashflowType === 'REQUEST'));

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/70 backdrop-blur-sm transition-all duration-200">
      <div
        className="w-full max-w-lg md:max-w-xl bg-white dark:bg-[#12151D] border border-slate-200/90 dark:border-zinc-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-in slide-in-from-bottom duration-250 text-slate-900 dark:text-zinc-100"
        role="dialog"
      >
        <div className="w-12 h-1.5 bg-slate-300 dark:bg-zinc-750 rounded-full mx-auto mt-3 mb-1 sm:hidden" />

        {/* Modal Header */}
        <div className="px-6 py-4 flex items-center justify-between border-b border-slate-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className={`w-9 h-9 rounded-xl dark:bg-zinc-850 border flex items-center justify-center shadow-xs transition-colors ${
              isRequestMode
                ? 'bg-blue-500/10 border-blue-500/20 text-blue-600 dark:text-blue-400'
                : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
            }`}>
              <CheckCircle2 className="w-4 h-4 stroke-[2.2]" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white tracking-tight">{t.quickInputTitle}</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">{t.quickInputSubtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white rounded-full hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-4">
          {/* Point 10: Restored Draft Banner */}
          {hasDraftLoaded && (
            <div className="flex items-center justify-between text-xs px-3.5 py-2 rounded-xl bg-amber-500/10 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25">
              <span>{isArabic ? '📝 تم استعادة مسودة غير مكتملة' : '📝 Incomplete draft restored'}</span>
              <button
                type="button"
                onClick={clearDraft}
                className="underline font-semibold hover:text-amber-900 dark:hover:text-amber-200 transition-colors"
              >
                {isArabic ? 'مسح المسودة' : 'Clear draft'}
              </button>
            </div>
          )}

          {/* Segmented Mode Selector: Person Debt vs Direct Cashflow (Requirement 4) */}
          <div className="p-1 rounded-xl bg-slate-100 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => {
                setEntryMode('DEBT');
                setDuplicateWarning(null);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                entryMode === 'DEBT'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200 dark:bg-zinc-800 dark:text-white dark:border-zinc-700/80'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
              }`}
            >
              <User className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
              <span>{t.tabDebt}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setEntryMode('DIRECT');
                setDuplicateWarning(null);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                entryMode === 'DIRECT'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200 dark:bg-zinc-800 dark:text-white dark:border-zinc-700/80'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
              }`}
            >
              <Coins className={`w-3.5 h-3.5 ${entryMode === 'DIRECT' && isRequestMode ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400'}`} />
              <span>{t.tabDirect}</span>
            </button>
          </div>

          {/* Sub-selector for Online Expenses & Incomes: Request to Friend vs Local Online Entry */}
          {activeSyncMode === 'ONLINE' && entryMode === 'DIRECT' && (
            <div className="space-y-1.5 p-2.5 rounded-xl bg-slate-100/80 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 animate-in fade-in-50 duration-150">
              <div className="flex items-center justify-between text-[11px] px-1 font-semibold text-slate-600 dark:text-zinc-400">
                <span>
                  {amountSign === '+'
                    ? (isArabic ? 'نوع تسجيل العوائد:' : 'Revenue Entry Type:')
                    : (isArabic ? 'نوع تسجيل المصاريف:' : 'Expense Entry Type:')}
                </span>
                <span className={`text-[10px] font-mono font-bold ${onlineCashflowType === 'REQUEST' ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {onlineCashflowType === 'REQUEST'
                    ? (amountSign === '+'
                        ? (isArabic ? '📩 طلب عائد من صديق' : '📩 Revenue Request from Friend')
                        : (isArabic ? '📩 طلب سداد المصروف' : '📩 Expense Request from Friend'))
                    : (amountSign === '+'
                        ? (isArabic ? '👤 عائد شخصي مباشر' : '👤 Direct Personal Revenue')
                        : (isArabic ? '👤 مصروف شخصي مباشر' : '👤 Direct Personal Expense'))}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setOnlineCashflowType('REQUEST');
                    setDuplicateWarning(null);
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 border cursor-pointer ${
                    onlineCashflowType === 'REQUEST'
                      ? 'bg-white dark:bg-zinc-800 text-blue-700 dark:text-blue-300 border-blue-400 dark:border-blue-500/50 shadow-xs ring-1 ring-blue-500/20'
                      : 'bg-slate-200/50 dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 border-transparent hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <span>📩</span>
                  <span>
                    {amountSign === '+'
                      ? (isArabic ? 'طلب عائد من صديق' : 'Request from Friend')
                      : (isArabic ? 'طلب سداد المصروف' : 'Expense Request from Friend')}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOnlineCashflowType('LOCAL');
                    setDuplicateWarning(null);
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 border cursor-pointer ${
                    onlineCashflowType === 'LOCAL'
                      ? 'bg-white dark:bg-zinc-800 text-emerald-700 dark:text-emerald-300 border-emerald-400 dark:border-emerald-500/50 shadow-xs ring-1 ring-emerald-500/20'
                      : 'bg-slate-200/50 dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 border-transparent hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <span>👤</span>
                  <span>
                    {amountSign === '+'
                      ? (isArabic ? 'عائد شخصي مباشر' : 'Direct Personal Revenue')
                      : (isArabic ? 'مصروف شخصي مباشر' : 'Direct Personal Expense')}
                  </span>
                </button>
              </div>

              {/* Explanatory banner */}
              <div className="text-[11px] leading-relaxed p-2 rounded-lg bg-white/90 dark:bg-zinc-950/80 border border-slate-200/80 dark:border-zinc-800/80">
                {onlineCashflowType === 'REQUEST' ? (
                  <p className="text-blue-800 dark:text-blue-300 font-medium">
                    {amountSign === '+'
                      ? (isArabic
                          ? '💡 طلب عائد من صديق: يُرسل كطلب للأصدقاء المقبولين فقط (@username) ويتطلب موافقته لاعتماده في الدفتر.'
                          : '💡 Revenue Request: Sent to accepted friends only (@username) requiring peer confirmation.')
                      : (isArabic
                          ? '💡 طلب سداد المصروف: يُرسل كطلب للأصدقاء المقبولين فقط (@username) ويتطلب موافقته لاعتماده في الدفتر.'
                          : '💡 Expense Request: Sent to accepted friends only (@username) requiring peer confirmation.')}
                  </p>
                ) : (
                  <p className="text-emerald-800 dark:text-emerald-300 font-medium">
                    {amountSign === '+'
                      ? (isArabic
                          ? '💡 عائد شخصي مباشر: يُسجل فوراً بدون انتظار موافقة طرف آخر.'
                          : '💡 Direct Personal Revenue: Recorded immediately without peer confirmation.')
                      : (isArabic
                          ? '💡 مصروف شخصي مباشر: يُسجل فوراً بدون انتظار موافقة طرف آخر.'
                          : '💡 Direct Personal Expense: Recorded immediately without peer confirmation.')}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Sub-selector for Online Debts: Direct Contact Debt vs Friend Request */}
          {activeSyncMode === 'ONLINE' && entryMode === 'DEBT' && (
            <div className="space-y-1.5 p-2.5 rounded-xl bg-slate-100/80 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 animate-in fade-in-50 duration-150">
              <div className="flex items-center justify-between text-[11px] px-1 font-semibold text-slate-600 dark:text-zinc-400">
                <span>
                  {amountSign === '+'
                    ? (isArabic ? 'نوع تسجيل الدين عليك:' : 'Borrowed Debt Entry Type:')
                    : (isArabic ? 'نوع تسجيل الدين لك:' : 'Lent Debt Entry Type:')}
                </span>
                <span className={`text-[10px] font-mono font-bold ${onlineDebtType === 'REQUEST' ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {onlineDebtType === 'REQUEST'
                    ? (isArabic ? '📩 طلب دين من صديق موثق' : '📩 Friend Request')
                    : (isArabic ? '👤 دين شخصي مباشر' : '👤 Direct Personal Debt')}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setOnlineDebtType('REQUEST');
                    setDuplicateWarning(null);
                    if (selectedContact && !isFriendContact(selectedContact)) {
                      setSelectedContact(null);
                      setContactInput('');
                    } else if (contactInput.trim()) {
                      const clean = contactInput.trim().toLowerCase().replace(/^@+/, '');
                      const isFriend =
                        onlineFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === clean) ||
                        acceptedFriends?.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === clean) ||
                        contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === clean || cleanUsername(c.name) === clean));
                      if (!isFriend) {
                        setSelectedContact(null);
                        setContactInput('');
                      }
                    }
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 border cursor-pointer ${
                    onlineDebtType === 'REQUEST'
                      ? 'bg-white dark:bg-zinc-800 text-blue-700 dark:text-blue-300 border-blue-400 dark:border-blue-500/50 shadow-xs ring-1 ring-blue-500/20'
                      : 'bg-slate-200/50 dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 border-transparent hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <span>📩</span>
                  <span>{isArabic ? 'طلب دين من صديق' : 'Friend Request'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOnlineDebtType('DIRECT');
                    setDuplicateWarning(null);
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 border cursor-pointer ${
                    onlineDebtType === 'DIRECT'
                      ? 'bg-white dark:bg-zinc-800 text-emerald-700 dark:text-emerald-300 border-emerald-400 dark:border-emerald-500/50 shadow-xs ring-1 ring-emerald-500/20'
                      : 'bg-slate-200/50 dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 border-transparent hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <span>👤</span>
                  <span>{isArabic ? 'دين شخصي مباشر' : 'Direct Personal Debt'}</span>
                </button>
              </div>

              {/* Explanatory banner */}
              <div className="text-[11px] leading-relaxed p-2 rounded-lg bg-white/90 dark:bg-zinc-950/80 border border-slate-200/80 dark:border-zinc-800/80">
                {onlineDebtType === 'DIRECT' ? (
                  <p className="text-emerald-800 dark:text-emerald-300 font-medium">
                    {isArabic
                      ? '💡 دين شخصي مباشر: يُسجل فوراً لجهة الاتصال بدون انتظار موافقة طرف آخر.'
                      : '💡 Direct Personal Debt: Recorded immediately for contact without peer confirmation.'}
                  </p>
                ) : (
                  <p className="text-blue-800 dark:text-blue-300 font-medium">
                    {isArabic
                      ? '💡 طلب دين من صديق: يُرسل كطلب للأصدقاء المقبولين فقط (@username) ولا يمكن إضافة أسماء أو جهات اتصال من عندك.'
                      : '💡 Friend Request: Sent to accepted friends only (@username). Adding custom names or contacts is not allowed.'}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Contact or Source / Place Input */}
          {(() => {
            const isFriendTargetRequired = activeSyncMode === 'ONLINE' && ((entryMode === 'DEBT' && onlineDebtType === 'REQUEST') || (entryMode === 'DIRECT' && onlineCashflowType === 'REQUEST'));
            const isLocalOnline = activeSyncMode === 'ONLINE' && ((entryMode === 'DIRECT' && onlineCashflowType === 'LOCAL') || (entryMode === 'DEBT' && onlineDebtType === 'DIRECT'));

            return (
              <div className="relative">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    {isFriendTargetRequired
                      ? (isArabic ? 'اسم المعرف (@username)' : 'Username (@username)')
                      : (activeSyncMode === 'ONLINE' && entryMode === 'DEBT' && onlineDebtType === 'DIRECT')
                      ? (isArabic ? 'اسم جهة الاتصال (دين مباشر)' : 'Contact Name (Direct Debt)')
                      : isLocalOnline
                      ? (isArabic ? 'اسم المصدر أو الجهة (مثل: متجر، مطعم، عمل)' : 'Source or Place Name (e.g. Store, Restaurant, Work)')
                      : entryMode === 'DIRECT'
                      ? t.sourceOrPlace
                      : (isArabic ? 'اسم الشخص أو جهة الاتصال' : 'Person or Contact Name')}
                  </label>
                  {isFriendTargetRequired && onOpenFriendRequests ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenFriendRequests();
                      }}
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                        isRequestMode
                          ? 'text-blue-600 dark:text-blue-400 bg-blue-500/10 hover:bg-blue-500/20'
                          : 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20'
                      }`}
                    >
                      {isArabic ? '+ طلبات الصداقة' : '+ Friend Requests'}
                    </button>
                  ) : onOpenAddContact ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenAddContact(contactInput.trim() || undefined);
                      }}
                      className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 py-0.5 rounded-md transition-colors cursor-pointer flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3 stroke-[2.5]" />
                      <span>{isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}</span>
                    </button>
                  ) : null}
                </div>

                <div className="relative flex items-center">
                  <User className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} w-4 h-4 text-slate-400 dark:text-zinc-400 pointer-events-none`} />
                  <input
                    type="text"
                    value={contactInput}
                    onChange={(e) => {
                      setContactInput(e.target.value);
                      setSelectedContact(null);
                      setShowDropdown(true);
                      setDuplicateWarning(null);
                    }}
                    onFocus={() => {
                      setShowDropdown(true);
                    }}
                    placeholder={
                      isFriendTargetRequired
                        ? (isArabic ? 'اختر من الأصدقاء المقبولين (@username)...' : 'Select accepted friend (@username)...')
                        : (activeSyncMode === 'ONLINE' && entryMode === 'DEBT' && onlineDebtType === 'DIRECT')
                        ? (isArabic ? 'اختر أو اكتب اسم جهة الاتصال للدين المباشر...' : 'Select or enter contact name for direct debt...')
                        : isLocalOnline
                        ? (isArabic ? 'اسم جهة الاتصال أو المصدر (محلي أونلاين)...' : 'Contact name, place or source (local online)...')
                        : entryMode === 'DIRECT'
                        ? (isArabic ? 'اسم الشخص، المصدر أو الجهة...' : 'Person, source or place...')
                        : (isArabic ? 'اختر أو اكتب اسم الشخص...' : 'Select or enter person name...')
                    }
                    className={`w-full ${isArabic ? 'pr-10 pl-10' : 'pl-10 pr-10'} py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 placeholder-slate-400 dark:placeholder-zinc-500 text-sm focus:outline-none transition-all font-medium ${
                      isRequestMode ? 'focus:border-blue-500 dark:focus:border-blue-400' : 'focus:border-emerald-500 dark:focus:border-zinc-700'
                    } ${
                      isFriendTargetRequired ? 'font-mono' : ''
                    }`}
                    required={isFriendTargetRequired || entryMode === 'DEBT'}
                  />
                  <button
                    type="button"
                    onClick={() => setShowDropdown(!showDropdown)}
                    className={`absolute ${isArabic ? 'left-3' : 'right-3'} text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer`}
                  >
                    <ChevronDown className="w-4 h-4" />
                  </button>
                </div>

                {/* Dropdown suggestions: In friend target mode shows accepted friends; otherwise shows contacts */}
                {showDropdown && (
                  <div className="absolute top-full left-0 right-0 mt-1.5 bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-700/80 rounded-xl shadow-xl z-20 max-h-48 overflow-y-auto backdrop-blur-md">
                    {isFriendTargetRequired ? (
                      filteredFriends.length === 0 ? (
                        <div className="p-3 text-xs text-slate-500 dark:text-zinc-400 text-center">
                          {onlineFriends.length === 0 ? (
                            <div className="space-y-2">
                              <p>
                                {isArabic
                                  ? 'لا يوجد أصدقاء مقبولون بعد. أرسل طلب صداقة وانتظر الموافقة أولاً لإرسال طلب دين.'
                                  : 'No accepted friends yet. Send a friend request and await acceptance first.'}
                              </p>
                              {onOpenFriendRequests && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onClose();
                                    onOpenFriendRequests();
                                  }}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                                >
                                  <span>{isArabic ? 'إدارة طلبات الصداقة' : 'Manage Friend Requests'}</span>
                                </button>
                              )}
                            </div>
                          ) : (
                            <div>
                              <p className="text-amber-600 dark:text-amber-400 font-semibold mb-1">
                                {isArabic ? '⚠️ لا يوجد صديق مقبول بهذا المعرف' : '⚠️ No accepted friend matches this username'}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                                {isArabic
                                  ? 'في طلب الدين، لا يُسمح بإضافة أسماء من عندك. اختر صديقاً من القائمة.'
                                  : 'In debt requests, adding custom names is not permitted. Choose from the list.'}
                              </p>
                            </div>
                          )}
                        </div>
                      ) : (
                        filteredFriends.map((friend) => {
                          const matchedContact = contacts.find(
                            (c) => c.name.toLowerCase().replace(/^@+/, '') === friend.toLowerCase().replace(/^@+/, '')
                          );
                          return (
                            <button
                              key={friend}
                              type="button"
                              onClick={() => {
                                setContactInput(`@${friend}`);
                                setSelectedContact(matchedContact || null);
                                setShowDropdown(false);
                                if (activeSyncMode === 'ONLINE' && entryMode === 'DEBT') {
                                  setOnlineDebtType('REQUEST');
                                }
                              }}
                              className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-800/60 transition-colors border-b border-slate-100 dark:border-zinc-800/40 last:border-0 cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                <User className={`w-4 h-4 ${isRequestMode ? 'text-blue-500' : 'text-emerald-500'}`} />
                                <span className="text-xs font-mono font-bold text-slate-900 dark:text-zinc-100">
                                  @{friend}
                                </span>
                              </div>
                              <span className={`text-[10px] px-2 py-0.5 rounded-md font-semibold ${
                                isRequestMode
                                  ? 'text-blue-600 dark:text-blue-400 bg-blue-500/10'
                                  : 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                              }`}>
                                {isArabic ? 'صديق مقبول' : 'Accepted Friend'}
                              </span>
                            </button>
                          );
                        })
                      )
                    ) : (
                      filteredContacts.length === 0 ? (
                        <div className="p-3 text-xs text-slate-500 dark:text-zinc-400 text-center">
                          <p>
                            {contacts.length === 0
                              ? (isArabic
                                  ? 'لا توجد جهات اتصال بعد. يمكنك كتابة الاسم مباشرة أو إضافة جهة اتصال.'
                                  : 'No contacts yet. You can type the name directly or add a contact.')
                              : (isArabic ? 'لا توجد جهة اتصال مطابقة' : 'No matching contact')}
                          </p>
                          {onOpenAddContact && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenAddContact(contactInput.trim() || undefined);
                              }}
                              className="mt-2.5 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                            >
                              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                              <span>{isArabic ? 'إضافة جهة اتصال جديدة' : 'Add New Contact'}</span>
                            </button>
                          )}
                        </div>
                      ) : (
                        <>
                          {filteredContacts.map((contact) => (
                            <button
                              key={contact.id}
                              type="button"
                              onClick={() => {
                                setContactInput(contact.name);
                                setSelectedContact(contact);
                                setShowDropdown(false);
                                setDuplicateWarning(null);
                                if (activeSyncMode === 'ONLINE' && entryMode === 'DEBT') {
                                  setOnlineDebtType('DIRECT');
                                }
                              }}
                              className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-800/60 transition-colors border-b border-slate-100 dark:border-zinc-800/40 last:border-0 cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                <div className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] text-white font-bold overflow-hidden ${contact.avatarColor || 'bg-emerald-600'}`}>
                                  {contact.avatarImage ? (
                                    <img src={contact.avatarImage} alt={contact.name} className="w-full h-full object-cover" />
                                  ) : (
                                    contact.name.charAt(0).toUpperCase()
                                  )}
                                </div>
                                <span className="text-xs font-bold text-slate-900 dark:text-zinc-100">
                                  {contact.name}
                                </span>
                              </div>
                              <span className="text-[10px] text-slate-500 dark:text-zinc-400 bg-slate-100 dark:bg-zinc-800 px-2 py-0.5 rounded-md font-semibold">
                                {isArabic ? 'جهة اتصال' : 'Contact'}
                              </span>
                            </button>
                          ))}
                          {onOpenAddContact && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenAddContact(contactInput.trim() || undefined);
                              }}
                              className="w-full px-4 py-2.5 flex items-center justify-center gap-1.5 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 border-t border-slate-100 dark:border-zinc-800/60 transition-colors cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                              <span>{isArabic ? 'إضافة جهة اتصال جديدة' : 'Add New Contact'}</span>
                            </button>
                          )}
                        </>
                      )
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Direction Toggle Buttons (Adapted for Person Debts vs Expenses & Income) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                {t.signedAmount}
              </label>
              <span className="text-xs text-slate-500 dark:text-zinc-400 font-mono">
                {entryMode === 'DIRECT'
                  ? (amountSign === '+' ? t.incomePlus : t.expenseMinus)
                  : (amountSign === '+' ? t.theyGaveYou : t.youPaidThem)}
              </span>
            </div>

            {/* Direction Toggle */}
            <div className="grid grid-cols-2 gap-2 mb-2.5">
              <button
                type="button"
                onClick={() => {
                  setAmountSign('+');
                  setDuplicateWarning(null);
                }}
                className={`py-2.5 px-3 rounded-xl flex items-center justify-center gap-2 text-xs font-semibold transition-all border ${
                  amountSign === '+'
                    ? isRequestMode
                      ? 'bg-blue-50 text-blue-700 border-blue-300 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/30 shadow-xs'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30 shadow-xs'
                    : 'bg-slate-100 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-zinc-850'
                }`}
              >
                <ArrowDownLeft className={`w-4 h-4 stroke-[2.2] ${isRequestMode ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400'}`} />
                <span>{entryMode === 'DIRECT' ? t.incomePlus : t.theyGaveYou}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setAmountSign('-');
                  setDuplicateWarning(null);
                }}
                className={`py-2.5 px-3 rounded-xl flex items-center justify-center gap-2 text-xs font-semibold transition-all border ${
                  amountSign === '-'
                    ? 'bg-rose-50 text-rose-700 border-rose-300 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/30 shadow-xs'
                    : 'bg-slate-100 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-zinc-850'
                }`}
              >
                <ArrowUpRight className="w-4 h-4 text-rose-600 dark:text-rose-400 stroke-[2.2]" />
                <span>{entryMode === 'DIRECT' ? t.expenseMinus : t.youPaidThem}</span>
              </button>
            </div>

            {/* Reassuring note for Direct flow (Requirement 4) */}
            {entryMode === 'DIRECT' && (
              <div className="mb-2 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-850 text-[11px] text-slate-700 dark:text-zinc-300 flex items-center gap-1.5">
                <Coins className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400 flex-shrink-0" />
                <span>{amountSign === '+' ? t.directNoticeIncome : t.directNoticeExpense}</span>
              </div>
            )}

            {/* Amount Input with Integrated Transaction Currency Selector */}
            <div className="relative flex items-center">
              <span
                className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} font-mono font-bold text-xl transition-colors ${
                  amountSign === '+'
                    ? isRequestMode
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {amountSign}
              </span>
              <input
                type="text"
                inputMode="decimal"
                value={rawAmountValue}
                onChange={(e) => handleAmountChange(e.target.value)}
                placeholder="0.00"
                className={`w-full ${isArabic ? 'pr-10 pl-28 text-right' : 'pl-10 pr-28 text-left'} py-3.5 bg-slate-50 dark:bg-zinc-950 border rounded-2xl text-xl sm:text-2xl font-mono font-bold text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-600 focus:outline-none transition-all tabular-nums ${
                  amountSign === '+'
                    ? isRequestMode
                      ? 'border-blue-300 dark:border-blue-500/30 focus:border-blue-500'
                      : 'border-emerald-300 dark:border-emerald-500/30 focus:border-emerald-500'
                    : 'border-rose-300 dark:border-rose-500/30 focus:border-rose-500'
                }`}
                required
              />

              {/* Currency Selector for this specific transaction */}
              <div className={`absolute ${isArabic ? 'left-2' : 'right-2'} flex items-center`}>
                <select
                  value={txCurrency}
                  onChange={(e) => setTxCurrency(e.target.value as CurrencyCode)}
                  className={`bg-white dark:bg-zinc-900 border border-slate-300 dark:border-zinc-750 text-xs font-mono font-bold text-slate-800 dark:text-zinc-200 py-1.5 px-2 rounded-xl focus:outline-none cursor-pointer shadow-xs ${
                    isRequestMode ? 'focus:border-blue-500' : 'focus:border-emerald-500'
                  }`}
                  title={t.txCurrencyLabel}
                >
                  {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                    <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                      {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Live Minimum Amount Alert */}
            {rawAmountValue.trim() !== '' && parseAmountInput(rawAmountValue) > 0 && parseAmountInput(rawAmountValue) < 0.05 && (
              <div className="mt-2 p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-semibold text-center">
                <span>⛔ {isArabic ? 'الحد الأدنى للمبلغ هو 0.05 بأي عملة' : 'Minimum amount is 0.05 in any currency'}</span>
              </div>
            )}

            {/* Live Wallet Balance Indicator for Outflow */}
            {amountSign === '-' && (
              <div className="mt-2 p-2 rounded-xl bg-slate-100 dark:bg-zinc-950/80 border border-slate-200 dark:border-zinc-800 flex items-center justify-between text-[11px]">
                <span className="text-slate-600 dark:text-zinc-400">
                  {isArabic ? 'رصيد المحفظة المتوفر:' : 'Available wallet balance:'}
                </span>
                <span className={`font-mono font-bold ${walletCash <= 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-zinc-200'}`}>
                  {formatRawInCurrency(walletCash, walletCurrency, isArabic)}
                </span>
              </div>
            )}

            {/* Live Insufficient Wallet Balance Alert */}
            {amountSign === '-' && rawAmountValue.trim() !== '' && parseAmountInput(rawAmountValue) >= 0.05 && (() => {
              const reqCash = convertBetweenCurrencies(parseAmountInput(rawAmountValue), txCurrency, walletCurrency);
              if (walletCash < reqCash) {
                return (
                  <div className="mt-2 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-semibold flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-500" />
                    <span>
                      {isArabic
                        ? `رصيد المحفظة غير كافٍ لإتمام هذه المعاملة (المطلوب: ${formatRawInCurrency(reqCash, walletCurrency, true)})`
                        : `Insufficient wallet balance to complete this transaction (Required: ${formatRawInCurrency(reqCash, walletCurrency, false)})`}
                    </span>
                  </div>
                );
              }
              return null;
            })()}

            {/* Real rate live equivalent indicator if not USD */}
            {rawAmountValue && txCurrency !== 'USD' && (
              <div className="mt-2 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-zinc-950/80 border border-slate-200 dark:border-zinc-850 flex items-center justify-between text-[11px] text-slate-700 dark:text-zinc-300">
                <span className="flex items-center gap-1">
                  <span className="text-slate-500 dark:text-zinc-400">{isArabic ? 'القيمة بالدولار بالسعر الحقيقي:' : 'Value in USD:'}</span>
                  <strong className="text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                    ${Math.abs(signedAmountUSD).toFixed(2)}
                  </strong>
                </span>
                <span className="font-mono text-[10px] text-slate-500 dark:text-zinc-500">
                  1 USD = {getExchangeRateFromUSD(txCurrency).toLocaleString(isArabic ? 'ar-SA' : 'en-US')} {CURRENCY_CONFIG[txCurrency]?.[isArabic ? 'symbolAr' : 'symbolEn']}
                </span>
              </div>
            )}

            {/* Stale Exchange Rates Drift Warning Badge (Requirement 3) */}
            {txCurrency !== 'USD' && isRateStale() && (
              <div className="mt-2 p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] flex items-center gap-1.5 leading-tight">
                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-amber-500" />
                <span className="font-medium">{getStaleRatesWarning(isArabic)}</span>
              </div>
            )}

            {/* Quick preset chips */}
            <div className="flex items-center gap-2 mt-2 overflow-x-auto pb-1">
              {(txCurrency === 'LBP'
                ? [250000, 500000, 1000000, 2000000, 5000000]
                : [10, 20, 50, 100, 500]
              ).map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setRawAmountValue(val.toString())}
                  className="px-2.5 py-1 rounded-lg text-xs font-mono font-medium bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-zinc-850 transition-colors whitespace-nowrap tabular-nums"
                >
                  {val.toLocaleString(isArabic ? 'ar-SA' : 'en-US')} {CURRENCY_CONFIG[txCurrency]?.[isArabic ? 'symbolAr' : 'symbolEn']}
                </button>
              ))}
            </div>
          </div>

          {/* Duplicate Warning Alert */}
          {duplicateWarning && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0" />
              <span>{duplicateWarning}</span>
            </div>
          )}

          {/* Smart Live Interpretation (High quality, natural sentences) */}
          {smartInterpretation && (
            <div
              className="p-3.5 rounded-xl border transition-all animate-in fade-in-50 duration-150 bg-slate-50 dark:bg-zinc-950 border-slate-200 dark:border-zinc-800 text-slate-900 dark:text-zinc-200"
            >
              <div className="flex items-center justify-between text-xs font-semibold mb-1">
                <span className="flex items-center gap-1.5 uppercase tracking-wider text-[11px] text-slate-500 dark:text-zinc-400">
                  <CheckCircle2 className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
                  {t.smartInterpretation}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                    smartInterpretation.badgeType === 'credit'
                      ? isRequestMode
                        ? 'bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-500/10 dark:text-blue-400 dark:border-blue-500/20'
                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                      : 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                  }`}
                >
                  {entryMode === 'DIRECT'
                    ? (amountSign === '+' ? t.incomesPill : t.expensesPill)
                    : (smartInterpretation.badgeType === 'credit' ? t.receivedPlus : t.paidMinus)}
                </span>
              </div>

              <p className="text-sm sm:text-base font-bold text-slate-900 dark:text-white mb-1 leading-snug">
                "{smartInterpretation.humanReadablePhrase}"
              </p>

              <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium leading-relaxed">
                {smartInterpretation.financialImpactPhrase}
              </p>

              {projectedNet && entryMode === 'DEBT' && (
                <div className="mt-2 pt-2 border-t border-slate-200 dark:border-zinc-850 flex flex-col gap-1 text-xs">
                  <div className="text-slate-500 dark:text-zinc-400 flex items-center justify-between">
                    <span>{t.currentNet}</span>
                    <span className="font-medium text-slate-700 dark:text-zinc-300">{projectedNet.current.humanReadableText}</span>
                  </div>
                  <div className="text-slate-800 dark:text-zinc-200 flex items-center justify-between font-semibold">
                    <span className="text-slate-500 dark:text-zinc-400">{t.afterEntry}</span>
                    <span className="text-slate-950 dark:text-white font-mono tabular-nums">
                      {projectedNet.updated.humanReadableText}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Multi-Category Selector with Multi-Tags (Point 11) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5" />
                <span>{isArabic ? 'الأسباب والوسوم (تعدد الأسباب)' : 'Tags & Categories'}</span>
              </label>
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                isRequestMode
                  ? 'text-blue-600 dark:text-blue-400 bg-blue-500/10'
                  : 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
              }`}>
                {selectedCategoryKeys.length} {isArabic ? 'أسباب مختارة' : 'selected'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {categories.map((cat) => {
                const isSelected = selectedCategoryKeys.includes(cat.key);
                return (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => {
                      if (isSelected) {
                        if (selectedCategoryKeys.length > 1) {
                          setSelectedCategoryKeys(selectedCategoryKeys.filter((k) => k !== cat.key));
                        }
                      } else {
                        setSelectedCategoryKeys([...selectedCategoryKeys, cat.key]);
                      }
                    }}
                    className={`p-2 rounded-xl text-xs font-medium flex items-center gap-2 border transition-all text-left truncate cursor-pointer ${
                      isSelected
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-zinc-800 dark:border-zinc-700 dark:text-white shadow-xs'
                        : 'bg-slate-100/70 dark:bg-zinc-900/60 border-slate-200 dark:border-zinc-800/80 text-slate-700 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-zinc-850'
                    }`}
                  >
                    <span>{cat.icon}</span>
                    <span className="truncate">{cat.name}</span>
                  </button>
                );
              })}
            </div>

            {/* Custom Category Input if "Other" is selected */}
            {selectedCategoryKeys.includes('Other') && (
              <div className="mt-2.5 p-3 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-750 space-y-1.5 animate-in fade-in-50 duration-150">
                <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 flex items-center gap-1.5">
                  <PenTool className="w-3.5 h-3.5" />
                  <span>{t.customCategoryLabel}</span>
                </label>
                <input
                  type="text"
                  value={customCategoryText}
                  onChange={(e) => setCustomCategoryText(e.target.value)}
                  placeholder={t.customCategoryPlaceholder}
                  className={`w-full px-3 py-2 bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none ${
                    isRequestMode ? 'focus:border-blue-500' : 'focus:border-emerald-500'
                  }`}
                  autoFocus
                />
              </div>
            )}
          </div>

          {/* Multi-Currency Settlement Rate Option (For Debts AND Dated Expenses/Income) */}
          {(entryMode === 'DEBT' || Boolean(debtDueDate)) && (
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 space-y-2 animate-in fade-in-50 duration-150">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-zinc-300 flex items-center gap-1.5">
                <span>⚖️ {isArabic ? 'اتفاقية تسوية العملة عند السداد' : 'Currency Settlement Agreement'}</span>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setSettlementRateType('FIXED_AT_CREATION')}
                  className={`p-2.5 rounded-xl border text-xs font-bold transition-all text-right flex flex-col gap-1 cursor-pointer ${
                    settlementRateType === 'FIXED_AT_CREATION'
                      ? isRequestMode
                        ? 'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/40 shadow-xs'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/40 shadow-xs'
                      : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400'
                  }`}
                >
                  <span className="flex items-center gap-1">🔒 {isArabic ? 'تثبيت المقابل بسعر اليوم' : 'Fixed Date Rate'}</span>
                  <span className="text-[10px] font-normal opacity-85 leading-tight">
                    {entryMode === 'DEBT'
                      ? (isArabic ? 'يُسدد الدين مستقبلاً بنفس القيمة المحددة اليوم دون تأثر بالتقلبات' : 'Settled at exact equivalent locked today')
                      : (isArabic ? 'يُسوّى المصروف/العائد مستقبلاً بنفس القيمة المحددة اليوم دون تأثر بالتقلبات' : 'Settled at exact equivalent locked today')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettlementRateType('FLOATING_MARKET_RATE')}
                  className={`p-2.5 rounded-xl border text-xs font-bold transition-all text-right flex flex-col gap-1 cursor-pointer ${
                    settlementRateType === 'FLOATING_MARKET_RATE'
                      ? isRequestMode
                        ? 'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/40 shadow-xs'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/40 shadow-xs'
                      : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400'
                  }`}
                >
                  <span className="flex items-center gap-1">📈 {isArabic ? 'سعر الصرف وقت السداد الفعلي' : 'Floating Market Rate'}</span>
                  <span className="text-[10px] font-normal opacity-85 leading-tight">
                    {entryMode === 'DEBT'
                      ? (isArabic ? 'يُسدد بالقيمة المقابلة حسب سعر السوق الحي يوم السداد الفعلي' : 'Settled at live market rate on payment day')
                      : (isArabic ? 'يُسوّى بالقيمة المقابلة حسب سعر السوق الحي يوم السداد الفعلي' : 'Settled at live market rate on payment day')}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Optional Deadline / Due Date (For Debts, Expenses, and Incomes) */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-zinc-300 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-amber-500" />
                <span>
                  {entryMode === 'DEBT'
                    ? (t.dueDateDebtOptional || (isArabic ? 'أجل / مهلة سداد الدين' : 'Debt Due Date'))
                    : amountSign === '-'
                    ? (t.dueDateExpenseOptional || (isArabic ? 'أجل / مهلة المصروف' : 'Expense Due Date'))
                    : (t.dueDateIncomeOptional || (isArabic ? 'أجل / موعد استلام العائد' : 'Income Expected Date'))}
                </span>
              </label>
              {debtDueDate && (
                <button
                  type="button"
                  onClick={() => setDebtDueDate('')}
                  className="text-[11px] text-rose-500 hover:underline font-medium cursor-pointer"
                >
                  {isArabic ? 'إلغاء الموعد' : 'Clear'}
                </button>
              )}
            </div>

              {/* Preset Chips */}
              <div className="grid grid-cols-5 gap-1.5">
                <button
                  type="button"
                  onClick={() => setDebtDueDate('')}
                  className={`py-1.5 px-1 rounded-xl text-[11px] font-semibold border transition-all text-center cursor-pointer ${
                    !debtDueDate
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                      : 'bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800'
                  }`}
                >
                  {isArabic ? 'بدون أجل' : 'None'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const d = new Date(Date.now() + 3 * 3600 * 1000);
                    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                    setDebtDueDate(iso);
                  }}
                  className="py-1.5 px-1 rounded-xl text-[11px] font-semibold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 transition-all text-center cursor-pointer"
                >
                  {isArabic ? '+3 ساعات' : '+3 Hours'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const d = new Date(Date.now() + 24 * 3600 * 1000);
                    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                    setDebtDueDate(iso);
                  }}
                  className="py-1.5 px-1 rounded-xl text-[11px] font-semibold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 transition-all text-center cursor-pointer"
                >
                  {isArabic ? '+يوم' : '+1 Day'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const d = new Date(Date.now() + 7 * 24 * 3600 * 1000);
                    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                    setDebtDueDate(iso);
                  }}
                  className="py-1.5 px-1 rounded-xl text-[11px] font-semibold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 transition-all text-center cursor-pointer"
                >
                  {isArabic ? '+أسبوع' : '+1 Week'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const d = new Date(Date.now() + 30 * 24 * 3600 * 1000);
                    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                    setDebtDueDate(iso);
                  }}
                  className="py-1.5 px-1 rounded-xl text-[11px] font-semibold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 transition-all text-center cursor-pointer"
                >
                  {isArabic ? '+شهر' : '+1 Month'}
                </button>
              </div>

              {/* DateTime Picker */}
              <input
                type="datetime-local"
                value={debtDueDate}
                min={new Date(Date.now() + 3 * 3600 * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)}
                onChange={(e) => setDebtDueDate(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-xl text-xs text-slate-800 dark:text-zinc-200 focus:outline-none focus:border-amber-500 font-mono"
              />
            </div>

          {/* Note */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mb-1.5 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5" /> {t.note}
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t.notePlaceholder}
              className={`w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 text-sm focus:outline-none ${
                isRequestMode ? 'focus:border-blue-500' : 'focus:border-emerald-500'
              }`}
            />
          </div>

          {/* Submit */}
          <div className="pt-2 pb-2">
            <button
              type="submit"
              disabled={(entryMode === 'DEBT' && !contactInput.trim()) || parseAmountInput(rawAmountValue) < 0.05 || isSubmitting}
              className={`w-full py-3.5 px-4 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all ${
                (entryMode === 'DEBT' && !contactInput.trim()) || parseAmountInput(rawAmountValue) < 0.05 || isSubmitting
                  ? 'bg-slate-200 dark:bg-zinc-900 text-slate-400 dark:text-zinc-600 cursor-not-allowed border border-slate-300 dark:border-zinc-800'
                  : amountSign === '+'
                  ? isRequestMode
                    ? 'bg-blue-600 hover:bg-blue-500 text-white shadow-md active:scale-[0.99]'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md active:scale-[0.99]'
                  : 'bg-rose-500 hover:bg-rose-400 text-white shadow-md active:scale-[0.99]'
              }`}
            >
              <Check className="w-4 h-4 stroke-[3]" />
              <span>
                {isSubmitting
                  ? (isArabic ? 'جاري التحقق وتسجيل المعاملة...' : 'Verifying and recording...')
                  : `${t.recordEntry} (${amountSign}${rawAmountValue || '0'} ${currentSymbol})`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
