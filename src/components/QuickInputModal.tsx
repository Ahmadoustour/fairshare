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
} from 'lucide-react';
import { Contact, Transaction, ExpenseCategory, CurrencyCode, FlowType, AppSyncMode } from '../types';
import {
  parseSignedAmount,
  interpretTransaction,
  calculateNetBalance,
} from '../utils/smartParser';
import { CURRENCY_CONFIG, convertToBase, formatCurrencyValue, getExchangeRateFromUSD } from '../utils/currencyRates';
import { Language, TRANSLATIONS } from '../utils/translations';
import { apiService } from '../services/apiService';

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
  activeSyncMode = 'OFFLINE',
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const currencyMeta = CURRENCY_CONFIG[currencyCode];

  // Entry Mode: 'DEBT' (person debt) vs 'DIRECT' (direct expenses & income without debt!)
  const [entryMode, setEntryMode] = useState<'DEBT' | 'DIRECT'>(initialContactName ? 'DEBT' : 'DEBT');
  const [contactInput, setContactInput] = useState(initialContactName);
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const [targetUsername, setTargetUsername] = useState('');
  const [onlineSearchResults, setOnlineSearchResults] = useState<{ id: string; username: string; name: string; avatarColor?: string }[]>([]);
  const [isSearchingUsers, setIsSearchingUsers] = useState(false);
  const [amountSign, setAmountSign] = useState<'+' | '-'>(initialSign);
  const [rawAmountValue, setRawAmountValue] = useState('');
  const [txCurrency, setTxCurrency] = useState<CurrencyCode>(currencyCode);
  
  // Category state
  const [selectedCategoryKey, setSelectedCategoryKey] = useState<string>('General');
  const [customCategoryText, setCustomCategoryText] = useState('');
  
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

  useEffect(() => {
    if (isOpen) {
      if (initialContactName) {
        setEntryMode('DEBT');
        setContactInput(initialContactName);
        const match = contacts.find(
          (c) => c.name.toLowerCase() === initialContactName.toLowerCase()
        );
        setSelectedContact(match || null);
      } else {
        setContactInput('');
        setSelectedContact(null);
      }
      setAmountSign(initialSign);
      setRawAmountValue('');
      setTxCurrency(currencyCode);
      setNote('');
      setSelectedCategoryKey('General');
      setCustomCategoryText('');
      setIsSubmitting(false);
      setDuplicateWarning(null);
    }
  }, [isOpen, initialContactName, initialSign, contacts, currencyCode]);

  useEffect(() => {
    if (activeSyncMode !== 'ONLINE' || entryMode !== 'DEBT') {
      setOnlineSearchResults([]);
      return;
    }
    const cleanQ = contactInput.trim().replace(/^@/, '');
    if (!cleanQ || cleanQ.length < 1) {
      setOnlineSearchResults([]);
      return;
    }

    const timer = setTimeout(async () => {
      setIsSearchingUsers(true);
      const results = await apiService.searchUsers(cleanQ);
      setOnlineSearchResults(results);
      setIsSearchingUsers(false);
    }, 200);

    return () => clearTimeout(timer);
  }, [contactInput, activeSyncMode, entryMode]);

  const filteredContacts = useMemo(() => {
    if (!contactInput.trim()) return contacts;
    return contacts.filter((c) =>
      c.name.toLowerCase().includes(contactInput.toLowerCase().trim())
    );
  }, [contacts, contactInput]);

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

  // The actual category string to save
  const finalCategory = useMemo(() => {
    if (selectedCategoryKey === 'Other') {
      return customCategoryText.trim() || t.catOther;
    }
    const found = categories.find((c) => c.key === selectedCategoryKey);
    return found ? found.name : selectedCategoryKey;
  }, [selectedCategoryKey, customCategoryText, categories, t.catOther]);

  // Current active FlowType
  const currentFlowType: FlowType = useMemo(() => {
    if (entryMode === 'DIRECT') {
      return amountSign === '+' ? 'INCOME' : 'EXPENSE';
    }
    return amountSign === '+' ? 'THEY_GAVE_YOU' : 'YOU_PAID_THEM';
  }, [entryMode, amountSign]);

  // Convert entered amount in transaction's selected currency to base USD for unified accounting
  const signedAmountUSD = useMemo(() => {
    const num = parseFloat(rawAmountValue.replace(/[^0-9.]/g, ''));
    if (isNaN(num) || num <= 0) return 0;
    const signedTargetVal = amountSign === '-' ? -num : num;
    return convertToBase(signedTargetVal, txCurrency);
  }, [rawAmountValue, amountSign, txCurrency]);

  // Live interpretation preview
  const smartInterpretation = useMemo(() => {
    if (signedAmountUSD === 0) return null;
    const defaultName = entryMode === 'DIRECT'
      ? (amountSign === '+' ? (isArabic ? 'عوائد نقدية' : 'Income') : (isArabic ? 'مصاريف' : 'Expense'))
      : (isArabic ? 'الشخص' : 'Person');
    const name = contactInput.trim() || defaultName;
    return interpretTransaction(name, signedAmountUSD, currencyCode, isArabic, currentFlowType);
  }, [contactInput, signedAmountUSD, currencyCode, isArabic, currentFlowType, entryMode, amountSign]);

  // Projected Net Balance for Debt mode
  const projectedNet = useMemo(() => {
    if (entryMode !== 'DEBT') return null;
    const name = contactInput.trim();
    if (!name || signedAmountUSD === 0) return null;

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
  }, [entryMode, contactInput, signedAmountUSD, selectedContact, transactions, finalCategory, currencyCode, isArabic, currentFlowType]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (signedAmountUSD === 0 || isSubmitting) return;

    const isDirect = entryMode === 'DIRECT';
    const fallbackDirectName = amountSign === '+'
      ? (isArabic ? 'عوائد نقدية' : 'Cash Income')
      : (isArabic ? 'مصاريف نقدية' : 'Direct Expense');
    const name = contactInput.trim() || (isDirect ? fallbackDirectName : '');

    if (!isDirect && !name) return;

    const now = Date.now();
    if (now - lastSubmitTimeRef.current < 2000) {
      setDuplicateWarning(t.duplicateWarning);
      return;
    }

    setIsSubmitting(true);
    lastSubmitTimeRef.current = now;

    let contactId = isDirect ? undefined : selectedContact?.id;
    let newContactName: string | undefined = undefined;

    if (!isDirect) {
      if (!contactId) {
        const match = contacts.find((c) => c.name.toLowerCase() === name.toLowerCase());
        if (match) {
          contactId = match.id;
        } else {
          contactId = `c-${Date.now()}`;
          newContactName = name;
        }
      }
    }

    const parsedAmountVal = parseFloat(rawAmountValue.replace(/[^0-9.]/g, ''));
    const finalTargetUser = activeSyncMode === 'ONLINE'
      ? (targetUsername || contactInput.trim().replace(/^@/, ''))
      : undefined;

    const displayContactName = activeSyncMode === 'ONLINE' && !isDirect && finalTargetUser
      ? `@${finalTargetUser}`
      : name;

    onAddTransaction(
      {
        contactId,
        contactName: displayContactName,
        targetUsername: finalTargetUser,
        signedAmount: signedAmountUSD,
        originalAmount: parsedAmountVal,
        originalCurrency: txCurrency,
        category: finalCategory,
        note: note.trim() || undefined,
        date: new Date().toISOString(),
        flowType: currentFlowType,
        isDirectCashflow: isDirect,
        mode: activeSyncMode,
        status: activeSyncMode === 'ONLINE' ? 'PENDING_APPROVAL' : 'CONFIRMED',
        isImmutable: false,
      },
      newContactName
    );

    onClose();
  };

  if (!isOpen) return null;

  const currentSymbol = isArabic ? currencyMeta.symbolAr : currencyMeta.symbolEn;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/70 backdrop-blur-sm transition-all duration-200">
      <div
        className="w-full max-w-lg bg-white dark:bg-[#12151D] border border-slate-200/90 dark:border-zinc-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-in slide-in-from-bottom duration-250 text-slate-900 dark:text-zinc-100"
        role="dialog"
      >
        <div className="w-12 h-1.5 bg-slate-300 dark:bg-zinc-750 rounded-full mx-auto mt-3 mb-1 sm:hidden" />

        {/* Modal Header */}
        <div className="px-6 py-4 flex items-center justify-between border-b border-slate-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 dark:bg-zinc-850 border border-emerald-500/20 dark:border-zinc-750 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-xs">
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
          {/* Segmented Mode Selector: Person Debt vs Direct Cashflow (Requirement 4) */}
          <div className="p-1 rounded-xl bg-slate-100 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => {
                setEntryMode('DEBT');
                setDuplicateWarning(null);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${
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
              className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${
                entryMode === 'DIRECT'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200 dark:bg-zinc-800 dark:text-white dark:border-zinc-700/80'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
              }`}
            >
              <Coins className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{t.tabDirect}</span>
            </button>
          </div>

          {/* Contact or Source / Place Input */}
          <div className="relative">
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                {entryMode === 'DEBT'
                  ? activeSyncMode === 'ONLINE'
                    ? (isArabic ? 'اسم المعرف بالسيرفر (@username)' : 'Counterparty Username (@username)')
                    : t.contactName
                  : t.sourceOrPlace}
              </label>
              {activeSyncMode === 'ONLINE' && entryMode === 'DEBT' && (
                <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-md">
                  {isArabic ? 'توثيق أونلاين' : 'Online Sync'}
                </span>
              )}
            </div>

            <div className="relative flex items-center">
              <User className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} w-4 h-4 text-slate-400 dark:text-zinc-400 pointer-events-none`} />
              <input
                type="text"
                value={contactInput}
                onChange={(e) => {
                  setContactInput(e.target.value);
                  if (entryMode === 'DEBT') {
                    setSelectedContact(null);
                    setShowDropdown(true);
                  }
                  setDuplicateWarning(null);
                }}
                onFocus={() => {
                  if (entryMode === 'DEBT') setShowDropdown(true);
                }}
                placeholder={
                  entryMode === 'DEBT'
                    ? activeSyncMode === 'ONLINE'
                      ? (isArabic ? 'اكتب اسم المعرف (مثال: @sami)...' : 'Enter username (e.g. @sami)...')
                      : t.contactPlaceholder
                    : t.sourcePlaceholder
                }
                className={`w-full ${isArabic ? 'pr-10 pl-10' : 'pl-10 pr-10'} py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 placeholder-slate-400 dark:placeholder-zinc-500 text-sm focus:outline-none focus:border-emerald-500 dark:focus:border-zinc-700 transition-all font-medium ${
                  activeSyncMode === 'ONLINE' && entryMode === 'DEBT' ? 'font-mono' : ''
                }`}
                required={entryMode === 'DEBT'}
              />
              {entryMode === 'DEBT' && (
                <button
                  type="button"
                  onClick={() => setShowDropdown(!showDropdown)}
                  className={`absolute ${isArabic ? 'left-3' : 'right-3'} text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer`}
                >
                  <ChevronDown className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Dropdown suggestions: Server users in ONLINE mode vs local contacts in OFFLINE mode */}
            {entryMode === 'DEBT' && showDropdown && (
              <div className="absolute top-full left-0 right-0 mt-1.5 bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-700/80 rounded-xl shadow-xl z-20 max-h-48 overflow-y-auto backdrop-blur-md">
                {activeSyncMode === 'ONLINE' && onlineSearchResults.length > 0 ? (
                  <div>
                    <div className="px-3 py-1.5 text-[10px] font-bold text-slate-400 dark:text-slate-500 border-b border-slate-100 dark:border-zinc-800">
                      {isArabic ? 'المستخدمون المسجلون بالسيرفر' : 'Server Users Found'}
                    </div>
                    {onlineSearchResults.map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => {
                          setTargetUsername(u.username);
                          setContactInput(`@${u.username}`);
                          setSelectedContact(null);
                          setShowDropdown(false);
                        }}
                        className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-800/60 transition-colors border-b border-slate-100 dark:border-zinc-800/40 last:border-0 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-7 h-7 rounded-lg bg-gradient-to-br ${
                              u.avatarColor || 'from-emerald-500 to-teal-600'
                            } flex items-center justify-center text-xs font-bold text-white shadow-xs flex-shrink-0`}
                          >
                            {u.name.charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <span className="text-xs font-bold font-mono text-emerald-600 dark:text-emerald-400 block truncate">
                              @{u.username}
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-zinc-400 block truncate">
                              {u.name}
                            </span>
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                ) : filteredContacts.length > 0 ? (
                  <div>
                    {activeSyncMode === 'ONLINE' && (
                      <div className="px-3 py-1.5 text-[10px] font-bold text-slate-400 dark:text-slate-500 border-b border-slate-100 dark:border-zinc-800">
                        {isArabic ? 'جهات الاتصال السابقة' : 'Saved Contacts'}
                      </div>
                    )}
                    {filteredContacts.map((contact) => (
                      <button
                        key={contact.id}
                        type="button"
                        onClick={() => {
                          setContactInput(contact.name);
                          setSelectedContact(contact);
                          setShowDropdown(false);
                        }}
                        className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-800/60 transition-colors border-b border-slate-100 dark:border-zinc-800/40 last:border-0 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5">
                          <div
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold text-slate-700 dark:text-zinc-200 bg-slate-100 dark:bg-zinc-850 border border-slate-200 dark:border-zinc-750"
                          >
                            {contact.name.charAt(0).toUpperCase()}
                          </div>
                          <span className="text-sm font-medium text-slate-800 dark:text-zinc-200">{contact.name}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
          </div>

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
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30 shadow-xs'
                    : 'bg-slate-100 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-zinc-850'
                }`}
              >
                <ArrowDownLeft className="w-4 h-4 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />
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
                  amountSign === '+' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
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
                    ? 'border-emerald-300 dark:border-emerald-500/30 focus:border-emerald-500'
                    : 'border-rose-300 dark:border-rose-500/30 focus:border-rose-500'
                }`}
                required
              />

              {/* Currency Selector for this specific transaction */}
              <div className={`absolute ${isArabic ? 'left-2' : 'right-2'} flex items-center`}>
                <select
                  value={txCurrency}
                  onChange={(e) => setTxCurrency(e.target.value as CurrencyCode)}
                  className="bg-white dark:bg-zinc-900 border border-slate-300 dark:border-zinc-750 text-xs font-mono font-bold text-slate-800 dark:text-zinc-200 py-1.5 px-2 rounded-xl focus:outline-none focus:border-emerald-500 cursor-pointer shadow-xs"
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
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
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

          {/* Category Selector with "Other" */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mb-1.5 flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5" /> {t.category}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {categories.map((cat) => {
                const isSelected = selectedCategoryKey === cat.key;
                return (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => setSelectedCategoryKey(cat.key)}
                    className={`p-2 rounded-xl text-xs font-medium flex items-center gap-2 border transition-all text-left truncate ${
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
            {selectedCategoryKey === 'Other' && (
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
                  className="w-full px-3 py-2 bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
                  autoFocus
                />
              </div>
            )}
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
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 text-sm focus:outline-none focus:border-emerald-500"
            />
          </div>

          {/* Submit */}
          <div className="pt-2 pb-2">
            <button
              type="submit"
              disabled={(entryMode === 'DEBT' && !contactInput.trim()) || signedAmountUSD === 0 || isSubmitting}
              className={`w-full py-3.5 px-4 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all ${
                (entryMode === 'DEBT' && !contactInput.trim()) || signedAmountUSD === 0 || isSubmitting
                  ? 'bg-slate-200 dark:bg-zinc-900 text-slate-400 dark:text-zinc-600 cursor-not-allowed border border-slate-300 dark:border-zinc-800'
                  : amountSign === '+'
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md active:scale-[0.99]'
                  : 'bg-rose-500 hover:bg-rose-400 text-white shadow-md active:scale-[0.99]'
              }`}
            >
              <Check className="w-4 h-4 stroke-[3]" />
              <span>
                {t.recordEntry} ({amountSign}
                {rawAmountValue || '0'} {currentSymbol})
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
