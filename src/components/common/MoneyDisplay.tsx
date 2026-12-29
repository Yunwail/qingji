import { formatMoney } from '../../utils/money';

interface MoneyDisplayProps {
  cents: number;
  hidden?: boolean;
  showSign?: boolean;
  compact?: boolean;
  className?: string;
  symbolClassName?: string;
  decimalClassName?: string;
}

/**
 * Apple / Sure 风格的精致金融数字排版：
 * ¥ 符号微缩 + 主体整数高对比加粗 + 小数部分优雅微缩，提升扫读速度与高级感。
 */
export function MoneyDisplay({
  cents,
  hidden = false,
  showSign = false,
  compact = false,
  className = '',
  symbolClassName = 'text-[0.62em] font-bold opacity-75 mr-0.5',
  decimalClassName = 'text-[0.64em] font-bold opacity-70'
}: MoneyDisplayProps) {
  if (hidden) {
    return <span className={`num-display tracking-widest ${className}`}>****</span>;
  }

  const formatted = formatMoney(cents, { showSign, compact });
  // 拆出符号前缀 (+ / -)、¥、整数部分、小数部分
  const match = /^([+-]?)(¥)([^.]*)(\.\d+)?$/.exec(formatted);
  if (!match) {
    return <span className={`num-display ${className}`}>{formatted}</span>;
  }

  const [, sign, currency, intPart, decPart] = match;

  return (
    <span className={`num-display inline-flex items-baseline ${className}`}>
      {sign && <span className="mr-0.5 opacity-85">{sign}</span>}
      <span className={symbolClassName}>{currency}</span>
      <span>{intPart}</span>
      {decPart && <span className={decimalClassName}>{decPart}</span>}
    </span>
  );
}
