import React, { useState, useMemo } from 'react';
import {
  Archive,
  RotateCcw,
  Search,
  Clock,
  ChevronDown,
  ChevronUp,
  Lock,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode } from '../types';
import { formatCurrencyValue, formatRawInCurrency } from '../utils/currencyRates';
import { formatLocalDate } from '../utils/dateUtils';
import { Language, TRANSLATIONS, translateCategory } from '../utils/translations';

interface ArchiveViewProps {
  archivedContacts: Contact[];
  transactions: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  onRestoreContact: (contactId: string) => void;
  activeSyncMode?: 'OFFLINE' | 'ONLINE';
  onNavigateBack?: () => void;
}

export const ArchiveView: React.FC<ArchiveViewProps> = ({
  archivedContacts,
  transactions,
  currencyCode,
  lang,
  onRestoreContact,
  activeSyncMode = 'OFFLINE',
  onNavigateBack,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [searchQuery, setSearchQuery] = useState('');
  const [expandedContactId, setExpandedContactId] = useState<string | null>(null);

  const filteredContacts = useMemo(() => {
    if (!searchQuery.trim()) return archivedContacts;
    const q = searchQuery.toLowerCase().trim();
    return archivedContacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.notes?.toLowerCase().includes(q) ||
        c.phone?.includes(q)
    );
  }, [archivedContacts, searchQuery]);

  // Total archived transactions
  const totalArchivedTxsCount = useMemo(() => {
    const contactNames = new Set(archivedContacts.map((c) => c.name.toLowerCase()));
    const contactIds = new Set(archivedContacts.map((c) => c.id));
    return transactions.filter(
      (tx) =>
        Boolean(tx.isArchived) ||
        (tx.contactId && contactIds.has(tx.contactId)) ||
        (tx.contactName && contactNames.has(tx.contactName.toLowerCase()))
    ).length;
  }, [archivedContacts, transactions]);

  return (
    <div className="space-y-4 pb-24 animate-in fade-in duration-200">
      {/* Top Header Card */}
      <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shadow-xs flex-shrink-0">
              <Archive className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white tracking-tight">
                  {isArabic ? 'غرفة الأرشيف المالي' : 'Financial Archive Room'}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-mono">
                  {archivedContacts.length}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                {isArabic
                  ? 'سجلات الأشخاص والمعاملات المسوّاة مع إمكانية استعادتها فوراً'
                  : 'Archived settled persons & records with instant restore'}
              </p>
            </div>
          </div>

          {onNavigateBack && (
            <button
              type="button"
              onClick={onNavigateBack}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95"
            >
              {isArabic ? <ArrowRight className="w-3.5 h-3.5" /> : <ArrowLeft className="w-3.5 h-3.5" />}
              <span>{isArabic ? 'العودة للرئيسية' : 'Back to Main'}</span>
            </button>
          )}
        </div>

        {/* Quick Stat Highlights */}
        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/80">
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/70 dark:border-slate-800/60 flex items-center justify-between">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">
              {isArabic ? 'الأشخاص المؤرشفون' : 'Archived Persons'}
            </span>
            <span className="font-mono font-bold text-xs sm:text-sm text-slate-900 dark:text-white">
              {archivedContacts.length}
            </span>
          </div>

          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/70 dark:border-slate-800/60 flex items-center justify-between">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">
              {isArabic ? 'المعاملات المرتبطة' : 'Linked Records'}
            </span>
            <span className="font-mono font-bold text-xs sm:text-sm text-slate-900 dark:text-white">
              {totalArchivedTxsCount}
            </span>
          </div>
        </div>
      </div>

      {/* Search Bar */}
      <div className="relative">
        <Search className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-zinc-400`} />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={isArabic ? 'بحث في الأرشيف بالاسم أو الملاحظات أو الهاتف...' : 'Search archive by name, phone or notes...'}
          className={`w-full py-2.5 bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 rounded-2xl text-xs sm:text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500 shadow-xs placeholder-slate-400 font-medium ${
            isArabic ? 'pr-10 pl-4 text-right' : 'pl-10 pr-4 text-left'
          }`}
        />
      </div>

      {/* Archived Contacts List */}
      <div className="space-y-2.5">
        {filteredContacts.length === 0 ? (
          <div className="p-8 sm:p-12 text-center rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 space-y-3 shadow-xs">
            <div className="w-16 h-16 rounded-3xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto text-amber-600 dark:text-amber-400">
              <Archive className="w-8 h-8 stroke-[1.8]" />
            </div>
            <h4 className="text-sm sm:text-base font-bold text-slate-800 dark:text-zinc-200">
              {isArabic ? 'لا توجد جهات اتصال مؤرشفة حالياً' : 'No archived contacts found'}
            </h4>
            <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
              {isArabic
                ? 'عند أرشفة أي شخص مسوّى الحساب من شاشة تعديله، سينتقل هو وجميع معاملاته إلى هنا تلقائياً، لحفظ ونظافة شاشتك الرئيسية، ويمكنك استعادته في أي لحظة.'
                : 'When you archive any settled contact, they and all their transactions will be safely kept here to keep your main dashboard clean. You can restore them anytime.'}
            </p>
          </div>
        ) : (
          filteredContacts.map((contact) => {
            const isExpanded = expandedContactId === contact.id;
            const contactTxs = transactions.filter(
              (tx) => tx.contactId === contact.id || tx.contactName.toLowerCase() === contact.name.toLowerCase()
            );
            const netBalance = contact.netBalanceUSD || 0;
            const formattedNet = formatCurrencyValue(Math.abs(netBalance), currencyCode, isArabic);

            return (
              <div
                key={contact.id}
                className="rounded-3xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#121622] shadow-xs overflow-hidden transition-all"
              >
                <div className="p-3.5 sm:p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-11 h-11 rounded-2xl flex items-center justify-center text-white font-black text-base shadow-xs flex-shrink-0 ${
                        contact.avatarColor || 'bg-slate-500'
                      }`}
                    >
                      {contact.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                          {contact.name}
                        </h4>
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/25">
                          {isArabic ? 'مؤرشف' : 'Archived'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                        {contact.archivedAt && (
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            <span>{formatLocalDate(contact.archivedAt, isArabic)}</span>
                          </span>
                        )}
                        <span>•</span>
                        <span className="font-mono">
                          {contactTxs.length} {isArabic ? 'معاملة' : 'txs'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Actions & Balance */}
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <div className="text-right hidden sm:block">
                      <div className="text-[10px] text-slate-400 font-medium">
                        {netBalance > 0.01
                          ? isArabic ? 'مدين له' : 'You owe'
                          : netBalance < -0.01
                          ? isArabic ? 'مدين لك' : 'Owes you'
                          : isArabic ? 'خالص' : 'Settled'}
                      </div>
                      <div
                        className={`font-mono font-bold text-xs tabular-nums ${
                          netBalance > 0.01
                            ? 'text-rose-600 dark:text-rose-400'
                            : netBalance < -0.01
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-500'
                        }`}
                      >
                        {formattedNet}
                      </div>
                    </div>

                    {/* Restore Button */}
                    <button
                      type="button"
                      onClick={() => onRestoreContact(contact.id)}
                      className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95"
                      title={isArabic ? 'استعادة من الأرشيف' : 'Restore from Archive'}
                    >
                      <RotateCcw className="w-3.5 h-3.5 stroke-[2.2]" />
                      <span>{isArabic ? 'استعادة' : 'Restore'}</span>
                    </button>

                    {/* Expand/Collapse Toggle */}
                    <button
                      type="button"
                      onClick={() => setExpandedContactId(isExpanded ? null : contact.id)}
                      className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Expanded Transactions for this contact */}
                {isExpanded && (
                  <div className="px-4 pb-4 pt-1 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-zinc-950/40 space-y-2">
                    <div className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 pt-2 flex items-center justify-between">
                      <span>{isArabic ? 'المعاملات المؤرشفة لهذا الشخص:' : 'Archived transactions:'}</span>
                      <span className="font-mono">{contactTxs.length}</span>
                    </div>

                    {contactTxs.length === 0 ? (
                      <p className="text-xs text-slate-400 italic py-2 text-center">
                        {isArabic ? 'لا توجد معاملات مسجلة' : 'No transactions recorded'}
                      </p>
                    ) : (
                      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                        {contactTxs.map((tx) => {
                          const isCredit = tx.signedAmount > 0;
                          return (
                            <div
                              key={tx.id}
                              className="p-2.5 rounded-xl bg-white dark:bg-[#12151E] border border-slate-200/80 dark:border-zinc-800 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 dark:text-zinc-100 truncate">
                                  {translateCategory(tx.category, lang)}
                                  {tx.note && <span className="text-slate-400 font-normal"> - {tx.note}</span>}
                                </div>
                                <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                                  <Clock className="w-2.5 h-2.5" />
                                  <span>{formatLocalDate(tx.date, isArabic)}</span>
                                </div>
                              </div>
                              <span
                                className={`font-mono font-bold text-xs tabular-nums ${
                                  isCredit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {isCredit ? '+' : '-'}
                                {tx.originalAmount && tx.originalCurrency
                                  ? formatRawInCurrency(tx.originalAmount, tx.originalCurrency, isArabic)
                                  : formatCurrencyValue(Math.abs(tx.signedAmount), currencyCode, isArabic)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Permanent protection badge in Online mode */}
                    {activeSyncMode === 'ONLINE' && (
                      <div className="pt-2 border-t border-slate-200/80 dark:border-zinc-850 flex items-center justify-between text-[11px]">
                        <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-medium">
                          <Lock className="w-3 h-3" />
                          {isArabic
                            ? 'سجل أونلاين دائم: الحذف النهائي معطل لحماية السجلات المالية'
                            : 'Permanent Online Record: Deletion is permanently disabled'}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
