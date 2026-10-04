import React, { useState, useMemo } from 'react';
import {
  Search,
  Share2,
  CheckCircle2,
  ArrowDownLeft,
  ArrowUpRight,
  Trash2,
  Calendar,
  Tag,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Coins,
  Receipt,
} from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { interpretTransaction } from '../utils/smartParser';
import {
  formatCurrencyValue,
  formatRawInCurrency,
  getPaymentMethodPhrase,
  formatTransactionInCurrency,
} from '../utils/currencyRates';
import { Language, TRANSLATIONS, translateCategory } from '../utils/translations';
import { DeleteConfirmModal } from './DeleteConfirmModal';

interface UnifiedExpensesAndGroupsProps {
  transactions: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  onDeleteTransaction: (id: string) => void;
}

export const UnifiedExpensesAndGroups: React.FC<UnifiedExpensesAndGroupsProps> = ({
  transactions,
  currencyCode,
  lang,
  onDeleteTransaction,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  type FilterMode = 'ALL' | 'EXPENSE' | 'INCOME' | 'CREDIT' | 'DEBIT';
  const [filterType, setFilterType] = useState<FilterMode>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedTxId, setCopiedTxId] = useState<string | null>(null);

  // Track expanded transaction card
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);

  // Delete modal state
  const [txToDelete, setTxToDelete] = useState<Transaction | null>(null);

  const toggleExpandTx = (id: string) => {
    setExpandedTxId((prev) => (prev === id ? null : id));
  };

  // Counts for filter pills
  const totalCount = transactions.length;
  const expenseCount = useMemo(
    () => transactions.filter((t) => t.flowType === 'EXPENSE').length,
    [transactions]
  );
  const incomeCount = useMemo(
    () => transactions.filter((t) => t.flowType === 'INCOME').length,
    [transactions]
  );
  const creditCount = useMemo(
    () => transactions.filter((t) => t.signedAmount > 0).length,
    [transactions]
  );
  const debitCount = useMemo(
    () => transactions.filter((t) => t.signedAmount < 0).length,
    [transactions]
  );

  // Filtered transactions
  const filteredTransactions = useMemo(() => {
    return transactions
      .filter((tx) => {
        if (filterType === 'EXPENSE' && tx.flowType !== 'EXPENSE') return false;
        if (filterType === 'INCOME' && tx.flowType !== 'INCOME') return false;
        if (filterType === 'CREDIT' && tx.signedAmount < 0) return false;
        if (filterType === 'DEBIT' && tx.signedAmount > 0) return false;

        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchName = tx.contactName.toLowerCase().includes(q);
          const matchNote = tx.note?.toLowerCase().includes(q);
          const matchCategory = tx.category.toLowerCase().includes(q);
          const matchAmount = tx.signedAmount.toString().includes(q);
          if (!matchName && !matchNote && !matchCategory && !matchAmount) {
            return false;
          }
        }

        return true;
      })
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [transactions, filterType, searchQuery]);

  // Grouped by date
  const groupedTransactions = useMemo(() => {
    const groupsMap: { [key: string]: Transaction[] } = {};
    const now = new Date();
    const todayStr = now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toDateString();

    const dateLocale = isArabic ? 'ar-SA' : 'en-US';

    filteredTransactions.forEach((tx) => {
      const d = new Date(tx.date);
      const dStr = d.toDateString();
      let label = d.toLocaleDateString(dateLocale, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      });

      if (dStr === todayStr) {
        label = t.today;
      } else if (dStr === yesterdayStr) {
        label = t.yesterday;
      }

      if (!groupsMap[label]) {
        groupsMap[label] = [];
      }
      groupsMap[label].push(tx);
    });

    return groupsMap;
  }, [filteredTransactions, isArabic, t]);

  const handleShareReceipt = (tx: Transaction, e: React.MouseEvent) => {
    e.stopPropagation();
    const interp = interpretTransaction(tx.contactName, tx.signedAmount, currencyCode, isArabic, tx.flowType);
    const dateFormatted = new Date(tx.date).toLocaleDateString(isArabic ? 'ar-SA' : 'en-US');
    const paymentPhrase = getPaymentMethodPhrase(tx.flowType || (tx.signedAmount >= 0), tx.originalCurrency || 'USD', isArabic);
    const text = isArabic
      ? `*إيصال FairShare*\n👤 الاسم / الجهة: ${tx.contactName}\n📝 التفاصيل: "${interp.humanReadablePhrase}"\n💵 الحركة: ${paymentPhrase}\n📅 التاريخ: ${dateFormatted}\n🏷️ الفئة: ${tx.category}\n${tx.note ? `💬 ملاحظة: ${tx.note}\n` : ''}عبر تطبيق FairShare`
      : `*FairShare Receipt*\n👤 Name / Source: ${tx.contactName}\n📝 Details: "${interp.humanReadablePhrase}"\n💵 Status: ${paymentPhrase}\n📅 Date: ${dateFormatted}\n🏷️ Category: ${tx.category}\n${tx.note ? `💬 Note: ${tx.note}\n` : ''}via FairShare Tracker`;

    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedTxId(tx.id);
      setTimeout(() => setCopiedTxId(null), 2000);
    }
  };

  const handleDeleteClick = (tx: Transaction, e: React.MouseEvent) => {
    e.stopPropagation();
    setTxToDelete(tx);
  };

  return (
    <div className="space-y-4">
      {/* Search Bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400`} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            className={`w-full ${isArabic ? 'pr-10 pl-4' : 'pl-10 pr-4'} py-2.5 bg-slate-900 border border-slate-800 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/50`}
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className={`absolute ${isArabic ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-white`}
            >
              {t.cancel}
            </button>
          )}
        </div>
      </div>

      {/* Direction & Flow Filter Pills with Counts on ALL pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        <button
          onClick={() => setFilterType('ALL')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 flex-shrink-0 ${
            filterType === 'ALL'
              ? 'bg-slate-700 text-white shadow-sm border border-slate-600'
              : 'bg-slate-900/70 text-slate-400 hover:bg-slate-800 border border-slate-800/80'
          }`}
        >
          <span>{t.all}</span>
          <span className="font-mono text-[11px] px-1.5 py-0.2 rounded-md bg-slate-800/80 font-bold">
            ({totalCount})
          </span>
        </button>

        <button
          onClick={() => setFilterType('EXPENSE')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all flex-shrink-0 ${
            filterType === 'EXPENSE'
              ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm'
              : 'bg-slate-900/70 text-slate-400 hover:bg-slate-800 border border-slate-800/80'
          }`}
        >
          <Receipt className="w-3.5 h-3.5 text-rose-400 stroke-[2.5]" />
          <span>{t.expensesPill}</span>
          <span className="font-mono text-[11px] px-1.5 py-0.2 rounded-md bg-rose-500/10 font-bold text-rose-300">
            ({expenseCount})
          </span>
        </button>

        <button
          onClick={() => setFilterType('INCOME')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all flex-shrink-0 ${
            filterType === 'INCOME'
              ? 'bg-teal-500/20 text-teal-300 border border-teal-500/40 shadow-sm'
              : 'bg-slate-900/70 text-slate-400 hover:bg-slate-800 border border-slate-800/80'
          }`}
        >
          <Coins className="w-3.5 h-3.5 text-teal-400 stroke-[2.5]" />
          <span>{t.incomesPill}</span>
          <span className="font-mono text-[11px] px-1.5 py-0.2 rounded-md bg-teal-500/10 font-bold text-teal-300">
            ({incomeCount})
          </span>
        </button>

        <button
          onClick={() => setFilterType('CREDIT')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all flex-shrink-0 ${
            filterType === 'CREDIT'
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
              : 'bg-slate-900/70 text-slate-400 hover:bg-slate-800 border border-slate-800/80'
          }`}
        >
          <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-400 stroke-[2.5]" />
          <span>{t.receivedPlus}</span>
          <span className="font-mono text-[11px] px-1.5 py-0.2 rounded-md bg-emerald-500/10 font-bold text-emerald-300">
            ({creditCount})
          </span>
        </button>

        <button
          onClick={() => setFilterType('DEBIT')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all flex-shrink-0 ${
            filterType === 'DEBIT'
              ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm'
              : 'bg-slate-900/70 text-slate-400 hover:bg-slate-800 border border-slate-800/80'
          }`}
        >
          <ArrowUpRight className="w-3.5 h-3.5 text-rose-400 stroke-[2.5]" />
          <span>{t.paidMinus}</span>
          <span className="font-mono text-[11px] px-1.5 py-0.2 rounded-md bg-rose-500/10 font-bold text-rose-300">
            ({debitCount})
          </span>
        </button>
      </div>

      {/* TRANSACTION FEED LIST */}
      <div className="space-y-4">
        {Object.keys(groupedTransactions).length === 0 ? (
          <div className="py-12 px-4 text-center rounded-2xl bg-slate-900/40 border border-slate-800/80">
            <Calendar className="w-8 h-8 text-slate-500 mx-auto mb-2" />
            <h3 className="text-sm font-bold text-slate-200">{t.noTransactions}</h3>
            <p className="text-xs text-slate-400 mt-1 max-w-xs mx-auto">{t.noTransactionsSub}</p>
          </div>
        ) : (
          Object.entries(groupedTransactions).map(([dateLabel, items]) => (
            <div key={dateLabel} className="space-y-2">
              <div className="flex items-center gap-2 px-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {dateLabel}
                </span>
                <div className="flex-1 h-px bg-slate-800/70" />
                <span className="text-[10px] text-slate-500 font-mono">
                  {items.length} {t.transactionsCount}
                </span>
              </div>

              <div className="space-y-2">
                {items.map((tx) => {
                  const interp = interpretTransaction(
                    tx.contactName,
                    tx.signedAmount,
                    currencyCode,
                    isArabic,
                    tx.flowType
                  );
                  const isCredit = tx.signedAmount >= 0;
                  const isExpanded = expandedTxId === tx.id;
                  const isDirect = !!tx.isDirectCashflow;
                  const isIncome = tx.flowType === 'INCOME';
                  const isExpense = tx.flowType === 'EXPENSE';

                  const formattedDate = new Date(tx.date).toLocaleDateString(
                    isArabic ? 'ar-SA' : 'en-US',
                    {
                      weekday: 'long',
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    }
                  );
                  const formattedTime = new Date(tx.date).toLocaleTimeString(
                    isArabic ? 'ar-SA' : 'en-US',
                    {
                      hour: '2-digit',
                      minute: '2-digit',
                    }
                  );

                  return (
                    <div
                      key={tx.id}
                      onClick={() => toggleExpandTx(tx.id)}
                      className={`group relative bg-slate-900/85 hover:bg-slate-850 border rounded-2xl transition-all shadow-sm cursor-pointer overflow-hidden ${
                        isExpanded
                          ? 'border-emerald-500/50 ring-1 ring-emerald-500/20'
                          : 'border-slate-800 hover:border-slate-700/80'
                      }`}
                    >
                      {/* Main Row */}
                      <div className="p-3.5 flex items-center justify-between gap-3">
                        {/* Avatar & Phrase */}
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div
                            className={`w-10 h-10 rounded-2xl flex items-center justify-center text-xs font-bold text-white shadow-sm flex-shrink-0 border ${
                              isIncome
                                ? 'bg-teal-900/60 border-teal-500/40 text-teal-300'
                                : isExpense
                                ? 'bg-rose-900/60 border-rose-500/40 text-rose-300'
                                : 'bg-slate-800 border-slate-700 text-white'
                            }`}
                          >
                            {isIncome ? (
                              <Coins className="w-5 h-5 text-teal-300" />
                            ) : isExpense ? (
                              <Receipt className="w-5 h-5 text-rose-300" />
                            ) : (
                              tx.contactName.charAt(0).toUpperCase()
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            {/* Full phrase */}
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`text-sm font-bold text-slate-100 ${
                                  isExpanded ? 'break-words' : 'truncate max-w-[220px] sm:max-w-none'
                                }`}
                              >
                                {interp.humanReadablePhrase}
                              </span>
                            </div>

                            {/* Category & Payment Method & Note snippet */}
                            <div className="flex items-center gap-1.5 mt-1 text-xs text-slate-400 flex-wrap">
                              <span
                                className={`inline-flex items-center gap-1 text-[10px] sm:text-[11px] px-2 py-0.5 rounded-lg font-bold border ${
                                  isCredit
                                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                    : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                                }`}
                              >
                                {getPaymentMethodPhrase(tx.flowType || isCredit, tx.originalCurrency || 'USD', isArabic)}
                              </span>

                              {isDirect && (
                                <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-teal-950/80 text-teal-300 border border-teal-800 font-bold">
                                  {isIncome ? t.incomesPill : t.expensesPill}
                                </span>
                              )}

                              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 font-medium">
                                <Tag className="w-2.5 h-2.5" />
                                {translateCategory(tx.category, lang)}
                              </span>

                              {tx.note && !isExpanded && (
                                <span className="text-slate-400 truncate italic max-w-[150px]">
                                  "{tx.note}"
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Right: Badge, Share, Delete, and Expand Chevron Arrow */}
                        <div className="flex items-center gap-2 flex-shrink-0">
                          {/* Amount Badge */}
                          <div className="flex flex-col items-end flex-shrink-0">
                            <div
                              className={`px-3 py-1.5 rounded-xl font-mono text-xs font-bold flex items-center gap-1 border shadow-xs ${
                                isCredit
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                              }`}
                            >
                              {isCredit ? (
                                <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-400 stroke-[2.5]" />
                              ) : (
                                <ArrowUpRight className="w-3.5 h-3.5 text-rose-400 stroke-[2.5]" />
                              )}
                              <span>
                                {isCredit ? '+' : '-'}
                                {formatTransactionInCurrency(tx, currencyCode, isArabic)}
                              </span>
                            </div>
                            {tx.originalCurrency && tx.originalCurrency !== currencyCode && (
                              <span className="text-[10px] text-slate-400 font-mono mt-0.5 whitespace-nowrap">
                                {isArabic ? 'الأصل: ' : 'Orig: '}
                                {formatRawInCurrency(tx.originalAmount || Math.abs(tx.signedAmount), tx.originalCurrency, isArabic)}
                              </span>
                            )}
                          </div>

                          {/* Quick Share */}
                          <button
                            type="button"
                            onClick={(e) => handleShareReceipt(tx, e)}
                            title={t.copyReceipt}
                            className="p-1.5 text-slate-400 hover:text-emerald-400 hover:bg-slate-800 rounded-lg transition-colors"
                          >
                            {copiedTxId === tx.id ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                            ) : (
                              <Share2 className="w-4 h-4" />
                            )}
                          </button>
                          
                          {/* Delete Button */}
                          <button
                            type="button"
                            onClick={(e) => handleDeleteClick(tx, e)}
                            title={t.deleteTx}
                            className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-slate-800 rounded-lg transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>

                          {/* Expand Arrow Indicator */}
                          <button
                            type="button"
                            className="p-1 text-slate-400 hover:text-white rounded-lg transition-colors"
                            title={isExpanded ? (isArabic ? 'طي التفاصيل' : 'Collapse details') : (isArabic ? 'عرض التفاصيل كاملة' : 'View full details')}
                          >
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4 text-emerald-400 stroke-[2.5]" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-slate-400 stroke-[2]" />
                            )}
                          </button>
                        </div>
                      </div>

                      {/* INLINE EXPANDED DETAILS */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-800/80 bg-slate-950/70 space-y-2.5 animate-in fade-in-50 duration-150">
                          {/* Full Readable Text Statement */}
                          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                              {isArabic ? 'نص المعاملة بالكامل:' : 'Full Transaction Statement:'}
                            </span>
                            <p className="text-sm font-extrabold text-white leading-relaxed break-words">
                              "{interp.humanReadablePhrase}"
                            </p>
                            <p className="text-xs text-slate-300">
                              {interp.financialImpactPhrase}
                            </p>
                          </div>

                          {/* Note / Memo if present */}
                          {tx.note && (
                            <div className="flex items-start gap-2 text-xs text-slate-300 p-2.5 rounded-xl bg-slate-900/60 border border-slate-800/60">
                              <FileText className="w-4 h-4 text-slate-400 flex-shrink-0 mt-0.5" />
                              <div>
                                <span className="text-slate-400 text-[11px] block font-semibold">
                                  {isArabic ? 'الملاحظة المسجلة:' : 'Memo:'}
                                </span>
                                <p className="text-slate-200 break-words mt-0.5 leading-relaxed">
                                  {tx.note}
                                </p>
                              </div>
                            </div>
                          )}

                          {/* Currency & Payment status row */}
                          <div className="flex items-center justify-between text-xs py-1.5 px-3 rounded-xl bg-slate-900/60 border border-slate-800">
                            <span className="text-slate-400 font-medium">
                              {isArabic ? 'العملة وطريقة الدفع:' : 'Currency & Payment:'}
                            </span>
                            <span className="font-bold text-emerald-300 font-mono">
                              {getPaymentMethodPhrase(tx.flowType || isCredit, tx.originalCurrency || 'USD', isArabic)}
                            </span>
                          </div>

                          {/* Date, Time, and Category Info */}
                          <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-slate-800/60 text-slate-400">
                            <div className="flex items-center gap-1.5">
                              <Clock className="w-3.5 h-3.5 text-slate-500 flex-shrink-0" />
                              <span>{formattedTime} • {formattedDate}</span>
                            </div>
                            <div className="flex items-center justify-end gap-1.5">
                              <Tag className="w-3.5 h-3.5 text-slate-500 flex-shrink-0" />
                              <span className="text-slate-300 font-medium">
                                {translateCategory(tx.category, lang)}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Delete Confirmation Modal */}
      <DeleteConfirmModal
        isOpen={!!txToDelete}
        onClose={() => setTxToDelete(null)}
        onConfirm={() => {
          if (txToDelete) {
            onDeleteTransaction(txToDelete.id);
            setTxToDelete(null);
          }
        }}
        lang={lang}
        itemTitle={txToDelete ? `${txToDelete.contactName} (${formatCurrencyValue(Math.abs(txToDelete.signedAmount), currencyCode, isArabic)})` : undefined}
      />
    </div>
  );
};
