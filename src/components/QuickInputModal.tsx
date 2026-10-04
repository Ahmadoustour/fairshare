import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  User,
  Tag,
  FileText,
  Sparkles,
  ChevronDown,
  Check,
  AlertCircle,
  PenTool,
  Coins,
  Receipt,
  ArrowDownLeft,
  ArrowUpRight,
} from 'lucide-react';
import { Contact, Transaction, ExpenseCategory, CurrencyCode, FlowType } from '../types';
import {
  parseSignedAmount,
  interpretTransaction,
  calculateNetBalance,
} from '../utils/smartParser';
import { CURRENCY_CONFIG, convertToBase, formatCurrencyValue, getExchangeRateFromUSD } from '../utils/currencyRates';
import { Language, TRANSLATIONS } from '../utils/translations';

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
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const currencyMeta = CURRENCY_CONFIG[currencyCode];

  // Entry Mode: 'DEBT' (person debt) vs 'DIRECT' (direct expenses & income without debt!)
  const [entryMode, setEntryMode] = useState<'DEBT' | 'DIRECT'>(initialContactName ? 'DEBT' : 'DEBT');
  const [contactInput, setContactInput] = useState(initialContactName);
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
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

    onAddTransaction(
      {
        contactId,
        contactName: name,
        signedAmount: signedAmountUSD,
        originalAmount: parsedAmountVal,
        originalCurrency: txCurrency,
        category: finalCategory,
        note: note.trim() || undefined,
        date: new Date().toISOString(),
        flowType: currentFlowType,
        isDirectCashflow: isDirect,
      },
      newContactName
    );

    onClose();
  };

  if (!isOpen) return null;

  const currentSymbol = isArabic ? currencyMeta.symbolAr : currencyMeta.symbolEn;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/80 backdrop-blur-sm transition-all duration-200">
      <div
        className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-in slide-in-from-bottom duration-300"
        role="dialog"
      >
        <div className="w-12 h-1.5 bg-slate-700/60 rounded-full mx-auto mt-3 mb-1 sm:hidden" />

        {/* Modal Header */}
        <div className="px-6 py-4 flex items-center justify-between border-b border-slate-800/80">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-white shadow-md shadow-emerald-500/20">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white tracking-tight">{t.quickInputTitle}</h2>
              <p className="text-xs text-slate-400">{t.quickInputSubtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white rounded-full hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-4">
          {/* Segmented Mode Selector: Person Debt vs Direct Cashflow (Requirement 4) */}
          <div className="p-1 rounded-2xl bg-slate-950 border border-slate-800 grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => {
                setEntryMode('DEBT');
                setDuplicateWarning(null);
              }}
              className={`py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                entryMode === 'DEBT'
                  ? 'bg-slate-800 text-white shadow-sm border border-slate-700'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <User className="w-3.5 h-3.5 text-emerald-400" />
              <span>{t.tabDebt}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setEntryMode('DIRECT');
                setDuplicateWarning(null);
              }}
              className={`py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                entryMode === 'DIRECT'
                  ? 'bg-emerald-500/20 text-emerald-300 shadow-sm border border-emerald-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Coins className="w-3.5 h-3.5 text-emerald-400" />
              <span>{t.tabDirect}</span>
            </button>
          </div>

          {/* Contact or Source / Place Input */}
          <div className="relative">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
              {entryMode === 'DEBT' ? t.contactName : t.sourceOrPlace}
            </label>
            <div className="relative flex items-center">
              <User className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} w-4 h-4 text-slate-400 pointer-events-none`} />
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
                placeholder={entryMode === 'DEBT' ? t.contactPlaceholder : t.sourcePlaceholder}
                className={`w-full ${isArabic ? 'pr-10 pl-10' : 'pl-10 pr-10'} py-3 bg-slate-800/80 border border-slate-700 rounded-xl text-white placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-all font-medium`}
                required={entryMode === 'DEBT'}
              />
              {entryMode === 'DEBT' && contacts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowDropdown(!showDropdown)}
                  className={`absolute ${isArabic ? 'left-3' : 'right-3'} text-slate-400 hover:text-slate-200`}
                >
                  <ChevronDown className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Dropdown suggestions for contacts in DEBT mode */}
            {entryMode === 'DEBT' && showDropdown && filteredContacts.length > 0 && (
              <div className="absolute top-full left-0 right-0 mt-1.5 bg-slate-800/95 border border-slate-700/80 rounded-xl shadow-xl z-20 max-h-48 overflow-y-auto backdrop-blur-md">
                {filteredContacts.map((contact) => (
                  <button
                    key={contact.id}
                    type="button"
                    onClick={() => {
                      setContactInput(contact.name);
                      setSelectedContact(contact);
                      setShowDropdown(false);
                    }}
                    className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-700/60 transition-colors border-b border-slate-700/40 last:border-0"
                  >
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white ${
                          contact.avatarColor || 'bg-emerald-600'
                        }`}
                      >
                        {contact.name.charAt(0).toUpperCase()}
                      </div>
                      <span className="text-sm font-medium text-slate-200">{contact.name}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Direction Toggle Buttons (Adapted for Person Debts vs Expenses & Income) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                {t.signedAmount}
              </label>
              <span className="text-xs text-slate-400 font-mono">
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
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 shadow-sm shadow-emerald-500/10'
                    : 'bg-slate-800/60 text-slate-400 border-slate-700/60 hover:bg-slate-800'
                }`}
              >
                <ArrowDownLeft className="w-4 h-4 text-emerald-400 stroke-[2.5]" />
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
                    ? 'bg-rose-500/20 text-rose-300 border-rose-500/50 shadow-sm shadow-rose-500/10'
                    : 'bg-slate-800/60 text-slate-400 border-slate-700/60 hover:bg-slate-800'
                }`}
              >
                <ArrowUpRight className="w-4 h-4 text-rose-400 stroke-[2.5]" />
                <span>{entryMode === 'DIRECT' ? t.expenseMinus : t.youPaidThem}</span>
              </button>
            </div>

            {/* Reassuring note for Direct flow (Requirement 4) */}
            {entryMode === 'DIRECT' && (
              <div className="mb-2 px-3 py-1.5 rounded-xl bg-slate-950/60 border border-slate-800 text-[11px] text-teal-300/90 flex items-center gap-1.5">
                <Coins className="w-3.5 h-3.5 text-teal-400 flex-shrink-0" />
                <span>{amountSign === '+' ? t.directNoticeIncome : t.directNoticeExpense}</span>
              </div>
            )}

            {/* Amount Input with Integrated Transaction Currency Selector */}
            <div className="relative flex items-center">
              <span
                className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} font-mono font-bold text-xl transition-colors ${
                  amountSign === '+' ? 'text-emerald-400' : 'text-rose-400'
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
                className={`w-full ${isArabic ? 'pr-10 pl-28 text-right' : 'pl-10 pr-28 text-left'} py-3.5 bg-slate-950/60 border rounded-2xl text-xl sm:text-2xl font-mono font-bold text-white placeholder-slate-600 focus:outline-none focus:ring-2 transition-all ${
                  amountSign === '+'
                    ? 'border-emerald-500/40 focus:ring-emerald-500/30'
                    : 'border-rose-500/40 focus:ring-rose-500/30'
                }`}
                required
              />

              {/* Currency Selector for this specific transaction */}
              <div className={`absolute ${isArabic ? 'left-2' : 'right-2'} flex items-center`}>
                <select
                  value={txCurrency}
                  onChange={(e) => setTxCurrency(e.target.value as CurrencyCode)}
                  className="bg-slate-900 border border-slate-700 text-xs font-mono font-bold text-emerald-400 py-1.5 px-2 rounded-xl focus:outline-none focus:ring-1 focus:ring-emerald-500/50 cursor-pointer shadow-sm"
                  title={t.txCurrencyLabel}
                >
                  {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                    <option key={code} value={code}>
                      {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Real rate live equivalent indicator if not USD */}
            {rawAmountValue && txCurrency !== 'USD' && (
              <div className="mt-2 px-3 py-1.5 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between text-[11px] text-slate-300">
                <span className="flex items-center gap-1">
                  <span className="text-slate-400">{isArabic ? 'القيمة بالدولار بالسعر الحقيقي:' : 'Value in USD:'}</span>
                  <strong className="text-emerald-400 font-mono">
                    ${Math.abs(signedAmountUSD).toFixed(2)}
                  </strong>
                </span>
                <span className="font-mono text-[10px] text-slate-500">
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
                  className="px-2.5 py-1 rounded-lg text-xs font-mono font-medium bg-slate-800/70 border border-slate-700 text-slate-300 hover:bg-slate-700 transition-colors whitespace-nowrap"
                >
                  {val.toLocaleString(isArabic ? 'ar-SA' : 'en-US')} {CURRENCY_CONFIG[txCurrency]?.[isArabic ? 'symbolAr' : 'symbolEn']}
                </button>
              ))}
            </div>
          </div>

          {/* Duplicate Warning Alert */}
          {duplicateWarning && (
            <div className="p-3 rounded-2xl bg-amber-950/40 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0" />
              <span>{duplicateWarning}</span>
            </div>
          )}

          {/* Smart Live Interpretation (High quality, natural sentences) */}
          {smartInterpretation && (
            <div
              className={`p-3.5 rounded-2xl border transition-all animate-in fade-in-50 duration-200 ${
                smartInterpretation.badgeType === 'credit'
                  ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                  : 'bg-rose-950/30 border-rose-500/30 text-rose-200'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-semibold mb-1">
                <span className="flex items-center gap-1.5 uppercase tracking-wider text-[11px] opacity-80">
                  <Sparkles className="w-3.5 h-3.5" />
                  {t.smartInterpretation}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                    smartInterpretation.badgeType === 'credit'
                      ? 'bg-emerald-500/30 text-emerald-300 border border-emerald-500/40'
                      : 'bg-rose-500/30 text-rose-300 border border-rose-500/40'
                  }`}
                >
                  {entryMode === 'DIRECT'
                    ? (amountSign === '+' ? t.incomesPill : t.expensesPill)
                    : (smartInterpretation.badgeType === 'credit' ? t.receivedPlus : t.paidMinus)}
                </span>
              </div>

              <p className="text-sm sm:text-base font-bold text-white mb-1 leading-snug">
                "{smartInterpretation.humanReadablePhrase}"
              </p>

              <p className="text-xs text-slate-300 font-medium leading-relaxed">
                {smartInterpretation.financialImpactPhrase}
              </p>

              {projectedNet && entryMode === 'DEBT' && (
                <div className="mt-2 pt-2 border-t border-slate-700/50 flex flex-col gap-1 text-xs">
                  <div className="text-slate-300 flex items-center justify-between">
                    <span className="text-slate-400">{t.currentNet}</span>
                    <span className="font-medium">{projectedNet.current.humanReadableText}</span>
                  </div>
                  <div className="text-slate-200 flex items-center justify-between font-semibold">
                    <span className="text-emerald-400/90">{t.afterEntry}</span>
                    <span className="text-white">
                      {projectedNet.updated.humanReadableText}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Category Selector with "Other" */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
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
                        ? 'bg-emerald-500/20 border-emerald-500/50 text-white'
                        : 'bg-slate-800/50 border-slate-700/60 text-slate-300 hover:bg-slate-800'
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
              <div className="mt-2.5 p-3 rounded-2xl bg-slate-800/90 border border-emerald-500/40 space-y-1.5 animate-in fade-in-50 duration-150">
                <label className="block text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                  <PenTool className="w-3.5 h-3.5" />
                  <span>{t.customCategoryLabel}</span>
                </label>
                <input
                  type="text"
                  value={customCategoryText}
                  onChange={(e) => setCustomCategoryText(e.target.value)}
                  placeholder={t.customCategoryPlaceholder}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white text-xs placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
                  autoFocus
                />
              </div>
            )}
          </div>

          {/* Note */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5" /> {t.note}
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t.notePlaceholder}
              className="w-full px-3.5 py-2.5 bg-slate-800/70 border border-slate-700 rounded-xl text-white placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>

          {/* Submit */}
          <div className="pt-2 pb-2">
            <button
              type="submit"
              disabled={(entryMode === 'DEBT' && !contactInput.trim()) || signedAmountUSD === 0 || isSubmitting}
              className={`w-full py-3.5 px-4 rounded-2xl font-bold text-sm flex items-center justify-center gap-2 shadow-lg transition-all ${
                (entryMode === 'DEBT' && !contactInput.trim()) || signedAmountUSD === 0 || isSubmitting
                  ? 'bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700'
                  : amountSign === '+'
                  ? 'bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 hover:brightness-110 shadow-emerald-500/20 active:scale-[0.99]'
                  : 'bg-gradient-to-r from-rose-500 to-red-500 text-white hover:brightness-110 shadow-rose-500/20 active:scale-[0.99]'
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
