import { Delete } from 'lucide-react';
import { expressionHasOperator } from '../../utils/money';

interface CalculatorKeypadProps {
  expression: string;
  onChange: (next: string) => void;
  onEvaluate: () => void;
  onSubmit: (keepOpen: boolean) => void;
  isEditing?: boolean;
  disabled?: boolean;
}

export function CalculatorKeypad({
  expression,
  onChange,
  onEvaluate,
  onSubmit,
  isEditing = false,
  disabled = false
}: CalculatorKeypadProps) {
  const hasOp = expressionHasOperator(expression);

  const appendChar = (char: string) => {
    if (disabled) return;
    if (char === '+' || char === '-') {
      if (!expression) return;
      if (/[+-]$/.test(expression)) {
        onChange(expression.slice(0, -1) + char);
        return;
      }
      if (expression.endsWith('.')) {
        onChange(expression.slice(0, -1) + char);
        return;
      }
      onChange(expression + char);
      return;
    }

    if (char === '.') {
      const lastSeg = expression.split(/[+-]/).pop() ?? '';
      if (lastSeg.includes('.')) return;
      if (!lastSeg) {
        onChange(expression + '0.');
      } else {
        onChange(expression + '.');
      }
      return;
    }

    // 数字键：限制小数点后最多 2 位
    const lastSeg = expression.split(/[+-]/).pop() ?? '';
    const dotIdx = lastSeg.indexOf('.');
    if (dotIdx >= 0 && lastSeg.length - dotIdx > 2) {
      return;
    }
    if (lastSeg === '0') {
      onChange(expression.slice(0, -1) + char);
      return;
    }
    if (expression.length >= 24) return;
    onChange(expression + char);
  };

  const handleBackspace = () => {
    if (!expression || disabled) return;
    onChange(expression.slice(0, -1));
  };

  const handleClear = () => {
    if (disabled) return;
    onChange('');
  };

  const numBtnClass =
    'min-h-[48px] rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xl font-semibold shadow-sm active:scale-95 active:bg-slate-100 dark:active:bg-slate-700 transition flex items-center justify-center select-none';

  const opBtnClass =
    'min-h-[48px] rounded-xl bg-slate-200/80 dark:bg-slate-700 text-slate-800 dark:text-slate-100 text-lg font-semibold active:scale-95 transition flex items-center justify-center select-none';

  return (
    <div className="bg-slate-100 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 p-2.5 safe-pb">
      <div className="grid grid-cols-4 gap-2">
        <button type="button" onClick={() => appendChar('7')} className={numBtnClass}>7</button>
        <button type="button" onClick={() => appendChar('8')} className={numBtnClass}>8</button>
        <button type="button" onClick={() => appendChar('9')} className={numBtnClass}>9</button>
        <button
          type="button"
          onClick={handleBackspace}
          onDoubleClick={handleClear}
          aria-label="退格"
          className={opBtnClass}
        >
          <Delete className="w-5 h-5" />
        </button>

        <button type="button" onClick={() => appendChar('4')} className={numBtnClass}>4</button>
        <button type="button" onClick={() => appendChar('5')} className={numBtnClass}>5</button>
        <button type="button" onClick={() => appendChar('6')} className={numBtnClass}>6</button>
        <button type="button" onClick={() => appendChar('+')} className={opBtnClass}>+</button>

        <button type="button" onClick={() => appendChar('1')} className={numBtnClass}>1</button>
        <button type="button" onClick={() => appendChar('2')} className={numBtnClass}>2</button>
        <button type="button" onClick={() => appendChar('3')} className={numBtnClass}>3</button>
        <button type="button" onClick={() => appendChar('-')} className={opBtnClass}>-</button>

        <button type="button" onClick={() => appendChar('.')} className={numBtnClass}>.</button>
        <button type="button" onClick={() => appendChar('0')} className={numBtnClass}>0</button>
        {!isEditing && !hasOp ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSubmit(true)}
            className="min-h-[48px] rounded-xl bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 text-sm font-semibold active:scale-95 transition flex items-center justify-center select-none"
          >
            再记一笔
          </button>
        ) : (
          <button type="button" onClick={handleClear} className={opBtnClass}>
            清空
          </button>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={() => (hasOp ? onEvaluate() : onSubmit(false))}
          className="min-h-[48px] rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-base font-bold shadow-sm active:scale-95 transition flex items-center justify-center select-none disabled:opacity-50"
        >
          {hasOp ? '=' : isEditing ? '保存' : '完成'}
        </button>
      </div>
    </div>
  );
}
