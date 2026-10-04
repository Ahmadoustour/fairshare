import React, { useState, useMemo } from 'react';
import {
  ArrowUpRight,
  ArrowDownLeft,
  CheckCircle,
  Share2,
  ChevronDown,
  ChevronUp,
  Plus,
  Search,
  User,
  Edit2,
} from 'lucide-react';
import { Contact, Transaction, NetBalance, CurrencyCode } from '../types';
import { formatCurrencyValue, formatRawInCurrency, getPaymentMethodPhrase } from '../utils/currencyRates';
import { Language, TRANSLATIONS, translateCategory } from '../utils/translations';
import { SettleConfirmModal } from './SettleConfirmModal';
import { EditContactModal } from './EditContactModal';

interface ContactCardListProps {
  contacts: Contact[];
  transactions: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  onQuickSettle: (contact: Contact, netBalance: NetBalance) => void;
  onShareWhatsApp: (contact: Contact, netBalance: NetBalance) => void;
  onAddNewContact: () => void;
  onOpenQuickInputForContact: (contactName: string, defaultSign: '+' | '-') => void;
  onUpdateContact: (updatedContact: Contact) => void;
}

export const ContactCardList: React.FC<ContactCardListProps> = ({
  contacts,
  transactions,
  currencyCode,
  lang,
  onQuickSettle,
  onShareWhatsApp,
  onAddNewContact,
  onOpenQuickInputForContact,
  onUpdateContact,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  // Search state for contacts
  const [contactSearchQuery, setContactSearchQuery] = useState('');

  // Track expanded contact
  const [expandedContactId, setExpandedContactId] = useState<string | null>(null);

  // Settle confirmation modal
  const [settleTarget, setSettleTarget] = useState<{
    contact: Contact;
    netBalance: NetBalance;
  } | null>(null);

  // Edit contact modal
  const [contactToEdit, setContactToEdit] = useState<Contact | null>(null);

  const toggleExpand = (contactId: string) => {
    setExpandedContactId((prev) => (prev === contactId ? null : contactId));
  };

  // Filter contacts based on search query
  const filteredContacts = useMemo(() => {
    if (!contactSearchQuery.trim()) return contacts;
    const q = contactSearchQuery.toLowerCase().trim();
    return contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.notes?.toLowerCase().includes(q) ||
        c.phone?.includes(q)
    );
  }, [contacts, contactSearchQuery]);

  const contactsWithBalances = useMemo(() => {
    return filteredContacts.map((contact) => {
      const netAmount = contact.netBalanceUSD ?? 0;
      const totalGiven = contact.totalGivenUSD ?? 0;
      const totalPaid = contact.totalPaidUSD ?? 0;
      const formattedAbs = formatCurrencyValue(Math.abs(netAmount), currencyCode, isArabic);

      let status: 'YOU_OWE' | 'OWES_YOU' | 'SETTLED' = 'SETTLED';
      let humanReadableText = isArabic
        ? `الحساب متسوي بالكامل مع ${contact.name}`
        : `All settled up with ${contact.name}`;
      let shortSummary = isArabic ? 'خالص' : 'Settled';

      if (netAmount > 0.01) {
        status = 'YOU_OWE';
        humanReadableText = isArabic
          ? `النتيجة الصافية: أنت مدين لـ ${contact.name} بـ ${formattedAbs}`
          : `Net Result: You owe ${contact.name} ${formattedAbs}`;
        shortSummary = isArabic ? `${t.youOwe} ${formattedAbs}` : `${t.youOwe} ${formattedAbs}`;
      } else if (netAmount < -0.01) {
        status = 'OWES_YOU';
        humanReadableText = isArabic
          ? `النتيجة الصافية: ${contact.name} مدين لك بـ ${formattedAbs}`
          : `Net Result: ${contact.name} owes you ${formattedAbs}`;
        shortSummary = isArabic ? `${t.owesYou} ${formattedAbs}` : `${t.owesYou} ${formattedAbs}`;
      }

      const contactTxs = transactions
        .filter(
          (t) =>
            !t.isDirectCashflow &&
            (t.contactId === contact.id ||
            t.contactName.toLowerCase() === contact.name.toLowerCase())
        )
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

      const net: NetBalance = {
        contactId: contact.id,
        contactName: contact.name,
        netAmount,
        status,
        formattedAmount: formattedAbs,
        humanReadableText,
        shortSummary,
        totalGivenToYou: totalGiven,
        totalPaidByYou: totalPaid,
        transactionCount: contactTxs.length,
      };

      return { contact, net, contactTxs };
    });
  }, [filteredContacts, transactions, currencyCode, isArabic, t]);

  return (
    <div className="space-y-3.5">
      {/* Header with Title and Add Contact */}
      <div className="flex items-center justify-between px-1">
        <div>
          <h3 className="text-sm font-bold text-white uppercase tracking-wider">
            {t.contactsTitle} ({contacts.length})
          </h3>
          <p className="text-[11px] text-slate-400">{t.contactsSubtitle}</p>
        </div>
        <button
          onClick={onAddNewContact}
          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-750 text-xs font-semibold text-slate-200 border border-slate-700/80 flex items-center gap-1.5 transition-colors flex-shrink-0"
        >
          <Plus className="w-3.5 h-3.5 text-emerald-400" />
          <span>{t.newContact}</span>
        </button>
      </div>

      {/* SEARCH BAR FOR CONTACTS */}
      <div className="relative">
        <Search className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400`} />
        <input
          type="text"
          value={contactSearchQuery}
          onChange={(e) => setContactSearchQuery(e.target.value)}
          placeholder={t.searchContactsPlaceholder}
          className={`w-full ${isArabic ? 'pr-10 pl-4' : 'pl-10 pr-4'} py-2.5 bg-slate-900 border border-slate-800 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/50`}
        />
        {contactSearchQuery && (
          <button
            onClick={() => setContactSearchQuery('')}
            className={`absolute ${isArabic ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-white`}
          >
            {t.cancel}
          </button>
        )}
      </div>

      {/* Grid of Contact Cards with Perfectly Fitted Mobile Proportions & Visible Arrows */}
      <div className="space-y-2.5">
        {contactsWithBalances.length === 0 ? (
          <div className="py-10 px-4 text-center rounded-2xl bg-slate-900/40 border border-slate-800">
            <User className="w-8 h-8 text-slate-500 mx-auto mb-2" />
            <p className="text-sm font-bold text-slate-300">{t.noContactsFound}</p>
            <p className="text-xs text-slate-500 mt-1">"{contactSearchQuery}"</p>
          </div>
        ) : (
          contactsWithBalances.map(({ contact, net, contactTxs }) => {
            const isExpanded = expandedContactId === contact.id;
            const isYouOwe = net.status === 'YOU_OWE';
            const isOwesYou = net.status === 'OWES_YOU';
            const isSettled = net.status === 'SETTLED';

            return (
              <div
                key={contact.id}
                className={`rounded-2xl border transition-all duration-200 overflow-hidden ${
                  isYouOwe
                    ? 'bg-amber-950/15 border-amber-500/30'
                    : isOwesYou
                    ? 'bg-emerald-950/15 border-emerald-500/30'
                    : 'bg-slate-900/70 border-slate-800'
                }`}
              >
                {/* Card Header: Guaranteed Arrow Positioning & Mobile-Fitted Width */}
                <div
                  onClick={() => toggleExpand(contact.id)}
                  className="p-3 sm:p-3.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-850/60 transition-colors select-none"
                >
                  {/* Left: Avatar & Names (Strict min-w-0 flex-1 so right side never overflows) */}
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div
                      className={`w-10 h-10 rounded-2xl flex items-center justify-center text-sm font-bold text-white shadow-md flex-shrink-0 ${
                        contact.avatarColor || 'bg-slate-700'
                      }`}
                    >
                      {contact.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h4 className="text-sm font-bold text-white flex items-center gap-1.5 truncate">
                        <span className="truncate">{contact.name}</span>
                        <span className="text-[10px] text-slate-400 font-normal flex-shrink-0">
                          ({contactTxs.length})
                        </span>
                      </h4>
                      <p className="text-[11px] font-medium text-slate-300 mt-0.5 truncate">
                        {net.humanReadableText}
                      </p>
                    </div>
                  </div>

                  {/* Right: Badge & Prominent Chevron Arrow (Always visible on all screen sizes!) */}
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <div
                      className={`px-2 py-1 rounded-xl text-[11px] font-bold border flex items-center gap-1 font-mono whitespace-nowrap shadow-xs ${
                        isYouOwe
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : isOwesYou
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                          : 'bg-slate-800 text-slate-400 border-slate-700'
                      }`}
                    >
                      {isYouOwe && <ArrowUpRight className="w-3 h-3 text-amber-400 stroke-[2.5]" />}
                      {isOwesYou && <ArrowDownLeft className="w-3 h-3 text-emerald-400 stroke-[2.5]" />}
                      {isSettled && <CheckCircle className="w-3 h-3 text-slate-400" />}
                      <span>{net.shortSummary}</span>
                    </div>

                    {/* Arrow Button */}
                    <div
                      className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-white rounded-lg transition-colors flex-shrink-0"
                      title={isExpanded ? t.hideDetails : t.showDetails}
                    >
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4 text-emerald-400 stroke-[2.5]" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400 stroke-[2.5]" />
                      )}
                    </div>
                  </div>
                </div>

                {/* INLINE EXPANDED BREAKDOWN (No Popups!) */}
                {isExpanded && (
                  <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-800/80 bg-slate-950/80 space-y-3 animate-in fade-in-50 duration-150">
                    {/* Numbers: Given vs Paid */}
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="p-2.5 rounded-xl bg-emerald-950/30 border border-emerald-500/30">
                        <span className="text-[10px] font-semibold text-emerald-300/90 block mb-0.5 truncate">
                          {t.inlineWhatHeGave}
                        </span>
                        <span className="text-sm sm:text-base font-extrabold text-emerald-400 font-mono">
                          +{formatCurrencyValue(net.totalGivenToYou, currencyCode, isArabic)}
                        </span>
                      </div>

                      <div className="p-2.5 rounded-xl bg-rose-950/30 border border-rose-500/30">
                        <span className="text-[10px] font-semibold text-rose-300/90 block mb-0.5 truncate">
                          {t.inlineWhatYouPaid}
                        </span>
                        <span className="text-sm sm:text-base font-extrabold text-rose-400 font-mono">
                          -{formatCurrencyValue(net.totalPaidByYou, currencyCode, isArabic)}
                        </span>
                      </div>
                    </div>

                    {/* Actions Bar (Includes Edit Button!) */}
                    <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-800/60 flex-wrap">
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => onOpenQuickInputForContact(contact.name, '+')}
                          className="py-1 px-2.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-xs font-bold transition-colors flex items-center gap-1"
                        >
                          <span>+</span>
                          <span>{isArabic ? 'استلمت (+)' : 'Got (+)'}</span>
                        </button>

                        <button
                          onClick={() => onOpenQuickInputForContact(contact.name, '-')}
                          className="py-1 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs font-bold transition-colors flex items-center gap-1"
                        >
                          <span>-</span>
                          <span>{isArabic ? 'دفعت (-)' : 'Paid (-)'}</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {/* Edit Person Button */}
                        <button
                          onClick={() => setContactToEdit(contact)}
                          className="py-1 px-2 rounded-xl bg-slate-800 hover:bg-slate-750 text-slate-300 border border-slate-700 text-xs font-semibold flex items-center gap-1 transition-colors"
                          title={t.editContact}
                        >
                          <Edit2 className="w-3 h-3 text-slate-400" />
                          <span>{t.editPersonBtn}</span>
                        </button>

                        <button
                          onClick={() => onShareWhatsApp(contact, net)}
                          className="py-1 px-2 rounded-xl bg-slate-800 hover:bg-slate-750 text-slate-300 border border-slate-700 text-xs font-semibold flex items-center gap-1 transition-colors"
                          title={t.whatsappShare}
                        >
                          <Share2 className="w-3 h-3 text-emerald-400" />
                          <span>{isArabic ? 'واتساب' : 'WhatsApp'}</span>
                        </button>

                        {!isSettled && (
                          <button
                            onClick={() => setSettleTarget({ contact, netBalance: net })}
                            className="py-1 px-2.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs font-bold flex items-center gap-1 transition-colors"
                          >
                            <CheckCircle className="w-3 h-3 text-emerald-400" />
                            <span>{t.settleBtn}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Inline list of recent transactions */}
                    {contactTxs.length > 0 && (
                      <div className="pt-2 border-t border-slate-800/60">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1.5">
                          {t.inlineRecentActivity}
                        </span>
                        <div className="space-y-1.5">
                          {contactTxs.slice(0, 4).map((tx) => {
                            const isCredit = tx.signedAmount >= 0;
                            const translatedCat = translateCategory(tx.category, lang);

                            return (
                              <div
                                key={tx.id}
                                className="p-2 rounded-xl bg-slate-950 border border-slate-800/80 flex items-center justify-between text-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <span className="font-semibold text-slate-200 block truncate">
                                    {tx.note || translatedCat}
                                  </span>
                                  <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                    <span
                                      className={`text-[9px] px-1.5 py-0.5 rounded font-bold border ${
                                        isCredit
                                          ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                          : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                                      }`}
                                    >
                                      {getPaymentMethodPhrase(isCredit, tx.originalCurrency || 'USD', isArabic)}
                                    </span>
                                    <span className="text-[10px] text-slate-500">
                                      {new Date(tx.date).toLocaleDateString(isArabic ? 'ar-SA' : 'en-US')} • {translatedCat}
                                    </span>
                                  </div>
                                </div>
                                <span
                                  className={`font-mono font-bold text-xs ${
                                    isCredit ? 'text-emerald-400' : 'text-rose-400'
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
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Settle Confirmation Modal */}
      <SettleConfirmModal
        isOpen={!!settleTarget}
        contact={settleTarget?.contact || null}
        netBalance={settleTarget?.netBalance || null}
        currencyCode={currencyCode}
        lang={lang}
        onClose={() => setSettleTarget(null)}
        onConfirm={() => {
          if (settleTarget) {
            onQuickSettle(settleTarget.contact, settleTarget.netBalance);
            setSettleTarget(null);
          }
        }}
      />

      {/* Edit Person Details Modal */}
      <EditContactModal
        isOpen={!!contactToEdit}
        contact={contactToEdit}
        onClose={() => setContactToEdit(null)}
        onSaveContact={(updated) => {
          onUpdateContact(updated);
          setContactToEdit(null);
        }}
        lang={lang}
      />
    </div>
  );
};
