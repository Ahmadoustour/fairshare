import React from 'react';
import { Delete, Fingerprint } from 'lucide-react';

interface PinKeypadProps {
  pin: string;
  maxDigits?: number;
  onKeyPress: (digit: string) => void;
  onDelete: () => void;
  onBiometric?: () => void;
  showBiometric?: boolean;
  isError?: boolean;
}

export const PinKeypad: React.FC<PinKeypadProps> = ({
  pin,
  maxDigits = 4,
  onKeyPress,
  onDelete,
  onBiometric,
  showBiometric = false,
  isError = false,
}) => {
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  const handleDigit = (digit: string) => {
    if (pin.length < maxDigits) {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(10);
      }
      onKeyPress(digit);
    }
  };

  const handleDelete = () => {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(12);
    }
    onDelete();
  };

  return (
    <div className="w-full max-w-[280px] mx-auto flex flex-col items-center gap-6">
      {/* PIN Dots Indicator */}
      <div
        className={`flex items-center justify-center gap-4 transition-transform duration-200 ${
          isError ? 'animate-bounce text-rose-500' : ''
        }`}
      >
        {Array.from({ length: maxDigits }).map((_, i) => {
          const isFilled = i < pin.length;
          return (
            <div
              key={i}
              className={`w-4 h-4 rounded-full transition-all duration-150 ${
                isFilled
                  ? isError
                    ? 'bg-rose-500 scale-125 shadow-md shadow-rose-500/50'
                    : 'bg-emerald-500 scale-125 shadow-md shadow-emerald-500/50'
                  : 'bg-slate-200 dark:bg-slate-700/80 border border-slate-300 dark:border-slate-600'
              }`}
            />
          );
        })}
      </div>

      {/* Numeric Grid (3x4) */}
      <div className="grid grid-cols-3 gap-3.5 w-full">
        {digits.map((digit) => (
          <button
            key={digit}
            type="button"
            onClick={() => handleDigit(digit)}
            className="w-16 h-16 sm:w-18 sm:h-18 mx-auto rounded-2xl bg-white dark:bg-[#161B26] hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-slate-200/80 dark:border-slate-800 text-xl font-bold text-slate-800 dark:text-slate-100 shadow-sm active:scale-95 transition-all flex items-center justify-center cursor-pointer select-none"
          >
            {digit}
          </button>
        ))}

        {/* Bottom Row: Biometrics or Empty, 0, Backspace */}
        <div className="flex items-center justify-center">
          {showBiometric && onBiometric ? (
            <button
              type="button"
              onClick={onBiometric}
              title="بصمة الإصبع"
              className="w-16 h-16 sm:w-18 sm:h-18 rounded-2xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 flex items-center justify-center active:scale-95 transition-all cursor-pointer"
            >
              <Fingerprint className="w-7 h-7 stroke-[2]" />
            </button>
          ) : (
            <div className="w-16 h-16 sm:w-18 sm:h-18" />
          )}
        </div>

        <button
          type="button"
          onClick={() => handleDigit('0')}
          className="w-16 h-16 sm:w-18 sm:h-18 mx-auto rounded-2xl bg-white dark:bg-[#161B26] hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-slate-200/80 dark:border-slate-800 text-xl font-bold text-slate-800 dark:text-slate-100 shadow-sm active:scale-95 transition-all flex items-center justify-center cursor-pointer select-none"
        >
          0
        </button>

        <button
          type="button"
          onClick={handleDelete}
          aria-label="حذف"
          disabled={pin.length === 0}
          className={`w-16 h-16 sm:w-18 sm:h-18 mx-auto rounded-2xl flex items-center justify-center active:scale-95 transition-all select-none ${
            pin.length > 0
              ? 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer'
              : 'text-slate-300 dark:text-slate-700 cursor-not-allowed'
          }`}
        >
          <Delete className="w-6 h-6 stroke-[2]" />
        </button>
      </div>
    </div>
  );
};
