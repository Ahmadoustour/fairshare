import React from 'react';
import { Delete, Fingerprint } from 'lucide-react';
import { Language } from '../utils/translations';

interface PinKeypadProps {
  pin: string;
  maxDigits?: number;
  onKeyPress: (digit: string) => void;
  onDelete: () => void;
  onBiometric?: () => void;
  showBiometric?: boolean;
  isError?: boolean;
  disabled?: boolean;
  lang?: Language;
}

const KEYPAD_BUTTONS = [
  { digit: '1', sub: '•' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
];

export const PinKeypad: React.FC<PinKeypadProps> = ({
  pin,
  maxDigits = 4,
  onKeyPress,
  onDelete,
  onBiometric,
  showBiometric = false,
  isError = false,
  disabled = false,
  lang = 'ar',
}) => {
  const handleDigit = (digit: string) => {
    if (disabled) return;
    if (pin.length < maxDigits) {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(10);
      }
      onKeyPress(digit);
    }
  };

  const handleDelete = () => {
    if (disabled) return;
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(12);
    }
    onDelete();
  };

  return (
    <div className="w-full max-w-[280px] sm:max-w-[300px] mx-auto flex flex-col items-center gap-7 select-none">
      {/* PIN Dots Indicator */}
      <div
        className={`flex items-center justify-center gap-4.5 py-1 transition-transform duration-200 ${
          isError ? 'animate-bounce' : ''
        }`}
        dir="ltr"
      >
        {Array.from({ length: maxDigits }).map((_, i) => {
          const isFilled = i < pin.length;
          return (
            <div
              key={i}
              className={`w-4 h-4 rounded-full transition-all duration-200 ${
                isFilled
                  ? isError
                    ? 'bg-rose-500 scale-125 shadow-lg shadow-rose-500/60 ring-4 ring-rose-500/20'
                    : 'bg-emerald-400 scale-125 shadow-lg shadow-emerald-400/60 ring-4 ring-emerald-400/20'
                  : 'bg-slate-800/80 border-2 border-slate-600/70'
              }`}
            />
          );
        })}
      </div>

      {/* Numeric Grid (3x4 strictly LTR like iOS/Android hardware keypads) */}
      <div className="grid grid-cols-3 gap-3.5 sm:gap-4 w-full" dir="ltr">
        {KEYPAD_BUTTONS.map(({ digit, sub }) => (
          <button
            key={digit}
            type="button"
            disabled={disabled}
            onClick={() => handleDigit(digit)}
            className="w-17 h-17 sm:w-19 sm:h-19 mx-auto rounded-full bg-slate-800/70 hover:bg-slate-700/80 active:bg-slate-600/90 active:scale-95 border border-slate-700/70 text-slate-100 shadow-md backdrop-blur-md flex flex-col items-center justify-center transition-all cursor-pointer select-none group disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <span className="text-xl sm:text-2xl font-bold tracking-tight leading-none text-white group-hover:text-emerald-300 transition-colors">
              {digit}
            </span>
            <span className="text-[9px] tracking-widest text-slate-400/80 font-mono font-medium mt-0.5 uppercase">
              {sub}
            </span>
          </button>
        ))}

        {/* Bottom Row: Biometrics or Empty, 0, Backspace */}
        <div className="flex items-center justify-center">
          {showBiometric && onBiometric ? (
            <button
              type="button"
              disabled={disabled}
              onClick={onBiometric}
              title={lang === 'ar' ? 'بصمة الإصبع' : 'Fingerprint'}
              className="w-17 h-17 sm:w-19 sm:h-19 rounded-full bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center active:scale-95 transition-all cursor-pointer shadow-sm shadow-emerald-500/10 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Fingerprint className="w-7 h-7 stroke-[2.2]" />
            </button>
          ) : (
            <div className="w-17 h-17 sm:w-19 sm:h-19" />
          )}
        </div>

        <button
          type="button"
          disabled={disabled}
          onClick={() => handleDigit('0')}
          className="w-17 h-17 sm:w-19 sm:h-19 mx-auto rounded-full bg-slate-800/70 hover:bg-slate-700/80 active:bg-slate-600/90 active:scale-95 border border-slate-700/70 text-slate-100 shadow-md backdrop-blur-md flex flex-col items-center justify-center transition-all cursor-pointer select-none group disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span className="text-xl sm:text-2xl font-bold tracking-tight leading-none text-white group-hover:text-emerald-300 transition-colors">
            0
          </span>
          <span className="text-[9px] tracking-widest text-slate-400/80 font-mono font-medium mt-0.5">
            +
          </span>
        </button>

        <button
          type="button"
          onClick={handleDelete}
          aria-label={lang === 'ar' ? 'حذف' : 'Delete'}
          disabled={disabled || pin.length === 0}
          className={`w-17 h-17 sm:w-19 sm:h-19 mx-auto rounded-full flex items-center justify-center active:scale-95 transition-all select-none ${
            !disabled && pin.length > 0
              ? 'text-slate-300 hover:text-white hover:bg-slate-800/50 cursor-pointer active:bg-slate-700/60'
              : 'text-slate-600/40 cursor-not-allowed'
          }`}
        >
          <Delete className="w-6 h-6 stroke-[2]" />
        </button>
      </div>
    </div>
  );
};
