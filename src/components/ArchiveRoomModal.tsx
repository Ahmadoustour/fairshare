import React, { useState, useMemo } from 'react';
import {
  Archive,
  X,
  RotateCcw,
  Search,
  Clock,
  ChevronDown,
  ChevronUp,
  Lock,
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode } from '../types';
import { formatCurrencyValue, formatRawInCurrency } from '../utils/currencyRates';
import { formatLocalDate } from '../utils/dateUtils';
import { Language, TRANSLATIONS, translateCategory } from '../utils/translations';

interface ArchiveRoomModalProps {
  isOpen: boolean;
  onClose: () => void;
  archivedContacts: Contact[];
  transactions: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  onRestoreContact: (contactId: string) => void;
  activeSyncMode?: 'OFFLINE' | 'ONLINE';
}

export const ArchiveRoomModal: React.FC<ArchiveRoomModalProps> = ({
  isOpen,
  onClose,
  archivedContacts,
  transactions,
  currencyCode,
  lang,
  onRestoreContact,
  activeSyncMode = 'OFFLINE',
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [searchQuery, setSearchQuery] = useState('');
  const [expandedContactId, setExpandedContactId] = useState<string | null>(null);

  const filteredContacts = useMemo(() => {
    if (!searchQuery.trim()) return archivedContacts;
    const rawQ = searchQuery;
    const q = rawQ.toLowerCase().trim();
    const hasTrailingSpace = rawQ.endsWith(' ');

    if (hasTrailingSpace) {
      const normQ = q.replace(/\s+/g, ' ');
      const exactMatches = archivedContacts.filter(
        (c) => (c.name || '').trim().replace(/\s+/g, ' ').toLowerCase() === normQ
      );
      if (exactMatches.length > 0) return exactMatches;
    }

    return archivedContacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.notes?.toLowerCase().includes(q) ||
        c.phone?.includes(q)
    );
  }, [archivedContacts, searchQuery]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/70 backdrop-blur-md animate-in fade-in duration-200">
      <div
        className="w-full max-w-xl bg-white dark:bg-[#11141C] border border-slate-200 dark:border-zinc-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] text-slate-900 dark:text-zinc-100"
        role="dialog"
      >
        {/* Header */}
        <div className="px-6 py-4.5 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shadow-xs">
              <Archive className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  {isArabic ? 'غرفة الأرشيف' : 'Archive Room'}
                </h3>
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                  {archivedContacts.length}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                {isArabic
                  ? 'سجلات الأشخاص والمعاملات المؤرشفة مع إمكانية استعادتها فوراً'
                  : 'Archived persons & their records with instant restore capability'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search Bar */}
        <div className="p-4 border-b border-slate-100 dark:border-zinc-850 bg-slate-50/50 dark:bg-zinc-900/40">
          <div className="relative flex items-center">
            <Search className={`absolute ${isArabic ? 'right-3' : 'left-3'} w-4 h-4 text-slate-400`} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isArabic ? 'بحث في الأرشيف بالاسم أو الملاحظات...' : 'Search archive by name or notes...'}
              className={`w-full py-2.5 bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500 placeholder-slate-400 font-medium ${
                isArabic ? 'pr-9 pl-4 text-right' : 'pl-9 pr-4 text-left'
              }`}
            />
          </div>
        </div>

        {/* Content List */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
          {filteredContacts.length === 0 ? (
            <div className="text-center py-12 px-4 space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-slate-100 dark:bg-zinc-850 flex items-center justify-center mx-auto text-slate-400 dark:text-zinc-500">
                <Archive className="w-7 h-7 stroke-[1.8]" />
              </div>
              <h4 className="text-sm font-bold text-slate-700 dark:text-zinc-300">
                {isArabic ? 'لا توجد جهات اتصال مؤرشفة حالياً' : 'No archived contacts found'}
              </h4>
              <p className="text-xs text-slate-500 dark:text-zinc-500 max-w-sm mx-auto">
                {isArabic
                  ? 'عند أرشفة أي جهة اتصال مسوّاة الحساب، ستنتقل هي وجميع معاملاتها إلى هنا تلقائياً ويمكنك استعادتها في أي وقت.'
                  : 'When you archive any settled contact, they and their transactions will be safely kept here and can be restored anytime.'}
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
                  className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#141722] shadow-xs overflow-hidden transition-all"
                >
                  <div className="p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center text-white font-bold text-sm shadow-xs flex-shrink-0 ${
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
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400 border border-slate-200 dark:border-zinc-700">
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
                          <span>
                            {contactTxs.length}{' '}
                            {isArabic ? 'معاملة' : 'txs'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Right side balance & restore actions */}
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <div className="text-right hidden sm:block">
                        <div className="text-[11px] text-slate-400 font-medium">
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
                        className="p-2 sm:px-3 sm:py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95"
                        title={isArabic ? 'استعادة من الأرشيف' : 'Restore from Archive'}
                      >
                        <RotateCcw className="w-3.5 h-3.5 stroke-[2.2]" />
                        <span className="hidden sm:inline">{isArabic ? 'استعادة' : 'Restore'}</span>
                      </button>

                      {/* Toggle Expand Transactions */}
                      <button
                        type="button"
                        onClick={() => setExpandedContactId(isExpanded ? null : contact.id)}
                        className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
                      >
                        {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Transactions for this contact */}
                  {isExpanded && (
                    <div className="px-4 pb-4 pt-1 border-t border-slate-100 dark:border-zinc-800/80 bg-slate-50/70 dark:bg-zinc-950/40 space-y-2">
                      <div className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 pt-2 flex items-center justify-between">
                        <span>{isArabic ? 'المعاملات المؤرشفة لهذا الشخص:' : 'Archived transactions:'}</span>
                        <span className="font-mono">{contactTxs.length}</span>
                      </div>

                      {contactTxs.length === 0 ? (
                        <p className="text-xs text-slate-400 italic py-2 text-center">
                          {isArabic ? 'لا توجد معاملات مسجلة' : 'No transactions recorded'}
                        </p>
                      ) : (
                        <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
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

                      {/* Permanent protection badge in Online mode - deletion completely impossible */}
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

        {/* Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-zinc-800 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-bold text-xs transition-all shadow-xs"
          >
            {isArabic ? 'إغلاق الأرشيف' : 'Close Archive'}
          </button>
        </div>
      </div>
    </div>
  );
};
