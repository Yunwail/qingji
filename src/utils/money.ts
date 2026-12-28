/** 单笔最大支持 99,999,999.99 元（远低于 Number.MAX_SAFE_INTEGER） */
export const MAX_AMOUNT_CENTS = 9_999_999_999;

/**
 * 将金额字符串或数字安全转换为整数“分”（cents）。
 * 采用字符串拆分元角分解析，避免 parseFloat * 100 的二进制浮点误差。
 */
export function parseAmountToCents(raw: string | number): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new Error('金额不是有效数字');
    }
    return parseAmountToCents(raw.toFixed(2));
  }

  const cleaned = raw
    .trim()
    .replace(/[¥￥,\s]/g, '')
    .replace(/元$/g, '');

  if (!cleaned) {
    throw new Error('金额不能为空');
  }

  const match = /^([+-])?(\d+)(?:\.(\d*))?$/.exec(cleaned);
  if (!match) {
    throw new Error(`无效的金额格式: ${raw}`);
  }

  const sign = match[1] === '-' ? -1 : 1;
  const intPartStr = match[2];
  const fracRaw = match[3] ?? '';

  if (intPartStr.length > 10) {
    throw new Error('金额超出允许上限');
  }

  const intPart = Number(intPartStr);
  // 超过 2 位小数按第 3 位四舍五入
  const padded = (fracRaw + '000').slice(0, 3);
  let fracCents = Number(padded.slice(0, 2));
  const thirdDigit = Number(padded[2]);
  if (thirdDigit >= 5) {
    fracCents += 1;
  }

  const absCents = intPart * 100 + fracCents;
  if (!Number.isSafeInteger(absCents) || absCents > MAX_AMOUNT_CENTS) {
    throw new Error('金额超出允许上限');
  }

  return sign * absCents;
}

export function centsToYuanString(cents: number, fixed = 2): string {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0;
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  if (fixed === 0 && fen === 0) {
    return `${sign}${yuan}`;
  }
  return `${sign}${yuan}.${String(fen).padStart(2, '0')}`;
}

export function formatMoney(
  cents: number,
  options?: { showSign?: boolean; symbol?: string; compact?: boolean }
): string {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0;
  const symbol = options?.symbol ?? '¥';
  const showSign = options?.showSign ?? false;
  const abs = Math.abs(safe);

  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  const yuanFormatted = yuan.toLocaleString('zh-CN');
  const numPart =
    options?.compact && fen === 0
      ? yuanFormatted
      : `${yuanFormatted}.${String(fen).padStart(2, '0')}`;

  if (safe < 0) {
    return `-${symbol}${numPart}`;
  }
  if (safe > 0 && showSign) {
    return `+${symbol}${numPart}`;
  }
  return `${symbol}${numPart}`;
}

export type CalcEvalResult =
  | { ok: true; cents: number }
  | { ok: false; error: string };

/**
 * 无 eval 的安全计算器表达式求值器（支持 + / - 运算，显式拦截除零与非法符号）。
 * 全部运算在“分”整数域内完成，彻底消除 0.1 + 0.2 !== 0.3 问题。
 */
export function evaluateCalculatorExpression(expr: string): CalcEvalResult {
  const trimmed = expr.replace(/\s+/g, '');
  if (!trimmed) {
    return { ok: false, error: '请输入金额' };
  }

  if (/[*/÷×]/.test(trimmed)) {
    if (/[/÷]0(?:\.0+)?(?:$|[+-])/.test(trimmed)) {
      return { ok: false, error: '不能除以 0' };
    }
    return { ok: false, error: '计算器仅支持加减运算' };
  }

  // 允许合法数字和 + - 运算符
  if (!/^[0-9.+-]+$/.test(trimmed)) {
    return { ok: false, error: '表达式包含非法字符' };
  }

  // 禁止末尾悬空运算符或连续运算符（如 "12++3", "12+-3", "12+"）
  if (/[+-]$/.test(trimmed) || /[+-]{2,}/.test(trimmed)) {
    return { ok: false, error: '请补全算式后再确认' };
  }

  // 词法拆分
  const tokens: Array<{ sign: 1 | -1; numStr: string }> = [];
  let i = 0;
  let currentSign: 1 | -1 = 1;

  if (trimmed[0] === '+') {
    i = 1;
  } else if (trimmed[0] === '-') {
    currentSign = -1;
    i = 1;
  }

  while (i < trimmed.length) {
    let start = i;
    let dotCount = 0;
    while (i < trimmed.length && trimmed[i] !== '+' && trimmed[i] !== '-') {
      if (trimmed[i] === '.') {
        dotCount += 1;
      }
      i += 1;
    }
    const numStr = trimmed.slice(start, i);
    if (!numStr || numStr === '.' || dotCount > 1) {
      return { ok: false, error: '数字格式不正确' };
    }
    const normalized = numStr.startsWith('.') ? `0${numStr}` : numStr;
    tokens.push({ sign: currentSign, numStr: normalized });

    if (i < trimmed.length) {
      currentSign = trimmed[i] === '-' ? -1 : 1;
      i += 1;
    }
  }

  let totalCents = 0;
  for (const token of tokens) {
    try {
      const tokenCents = parseAmountToCents(token.numStr);
      totalCents += token.sign * tokenCents;
      if (!Number.isSafeInteger(totalCents) || Math.abs(totalCents) > MAX_AMOUNT_CENTS) {
        return { ok: false, error: '金额超出最大范围' };
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '金额解析失败' };
    }
  }

  if (totalCents <= 0) {
    return { ok: false, error: '金额必须大于 0' };
  }

  return { ok: true, cents: totalCents };
}

export function expressionHasOperator(expr: string): boolean {
  const cleaned = expr.replace(/\s+/g, '');
  if (!cleaned) return false;
  // 忽略首位负号，只看中间是否存在 + / -
  return /[+-]/.test(cleaned.slice(1));
}
