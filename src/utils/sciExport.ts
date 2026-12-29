import { NPG_PALETTE_LIGHT } from './sciChartTheme';

export interface ExportableEChart {
  getDataURL: (opts?: {
    type?: 'png' | 'jpeg' | 'svg';
    pixelRatio?: number;
    backgroundColor?: string;
  }) => string;
}

export function downloadDataUrl(dataUrl: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
  }, 200);
}

/**
 * 导出 3x 高清纯白底 SCI 出版级 PNG 图表（无暗色遮罩，适合直接留档或分享）
 */
export function exportEChartPng(chart: ExportableEChart | null, fileName: string): boolean {
  if (!chart) return false;
  const dataUrl = chart.getDataURL({
    type: 'png',
    pixelRatio: 3,
    backgroundColor: '#FFFFFF'
  });
  downloadDataUrl(dataUrl, fileName.endsWith('.png') ? fileName : `${fileName}.png`);
  return true;
}

export interface PaperReportExportPayload {
  yearStr: string;
  enPeriod: string;
  periodTitle: string;
  customEnTitle?: string;
  customMasthead?: string;
  abstractText: string;
  table1Rows: Array<{ label: string; value: string; highlight?: boolean }>;
  table2Rows: Array<{ name: string; count: number; value: string; share: string }>;
  extraSections?: Array<{ title: string; items: string[] }>;
  keywords: string[];
  verdictTag: 'Strong Accept' | 'Minor Revision' | 'Major Revision';
  verdictDesc: string;
}

function wrapMixedText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of Array.from(text)) {
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * 纯本地 Canvas 2D 绘制出版级高清白底「论文月报」PNG（零第三方库依赖、2x Retina 锐利排版）。
 */
export function exportPaperReportPng(payload: PaperReportExportPayload, fileName: string): boolean {
  const W = 900;
  const padX = 64;
  const contentW = W - padX * 2;

  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) return false;

  const sansFont = '"Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
  const serifFont = 'Georgia, "Noto Serif SC", "Songti SC", serif';
  const monoFont = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  mctx.font = `400 22px ${sansFont}`;
  const abstractLines = wrapMixedText(mctx, payload.abstractText, contentW);
  mctx.font = `400 19px ${sansFont}`;
  const verdictLines = wrapMixedText(mctx, payload.verdictDesc, contentW - 210);

  const wrappedSections = (payload.extraSections ?? []).map((sec) => {
    mctx.font = `400 18px ${sansFont}`;
    const wrappedItems = sec.items.map((it) => wrapMixedText(mctx, `• ${it}`, contentW - 12));
    return { title: sec.title, wrappedItems };
  });
  const extraSectionsH = wrappedSections.reduce(
    (sum, s) =>
      sum + 46 + s.wrappedItems.reduce((acc, lines) => acc + lines.length * 27 + 6, 0) + 12,
    0
  );

  const table1H = 44 + payload.table1Rows.length * 42 + 24;
  const table2H = payload.table2Rows.length > 0 ? 52 + 44 + payload.table2Rows.length * 40 + 24 : 0;
  const totalH =
    60 + // top margin + masthead
    150 + // title + subtitle + PI
    46 +
    abstractLines.length * 34 +
    36 +
    table1H +
    table2H +
    extraSectionsH +
    52 + // keywords
    Math.max(88, verdictLines.length * 28 + 46) +
    64; // bottom padding

  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = totalH * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  ctx.scale(scale, scale);

  // 纸张暖白底
  ctx.fillStyle = '#FCFCFB';
  ctx.fillRect(0, 0, W, totalH);

  let y = 52;

  // 期刊眉题
  ctx.font = `600 14px ${monoFont}`;
  ctx.fillStyle = '#94A3B8';
  ctx.textAlign = 'left';
  ctx.fillText(payload.customMasthead ?? 'QINGJI TRANS. ON PERSONAL FINANCE', padX, y);
  ctx.textAlign = 'right';
  ctx.fillText(`VOL. ${payload.yearStr} · LOCAL`, W - padX, y);
  y += 14;
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(padX, y);
  ctx.lineTo(W - padX, y);
  ctx.stroke();

  // 标题区
  y += 48;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0F172A';
  ctx.font = `700 27px ${serifFont}`;
  ctx.fillText(
    payload.customEnTitle ?? `An Empirical Analysis of Personal Cash Flow in ${payload.enPeriod}`,
    W / 2,
    y
  );

  y += 34;
  ctx.fillStyle = '#475569';
  ctx.font = `600 20px ${sansFont}`;
  ctx.fillText(`${payload.periodTitle}个人财务实证分析报告`, W / 2, y);

  y += 28;
  ctx.fillStyle = '#94A3B8';
  ctx.font = `400 16px ${sansFont}`;
  ctx.fillText('Principal Investigator (Self) · Local IndexedDB Research Lab', W / 2, y);

  // Abstract
  y += 50;
  ctx.fillStyle = '#0F172A';
  ctx.font = `700 18px ${serifFont}`;
  ctx.fillText('ABSTRACT', W / 2, y);

  y += 34;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#334155';
  ctx.font = `400 22px ${sansFont}`;
  for (const line of abstractLines) {
    ctx.fillText(line, padX, y);
    y += 34;
  }

  // Table 1 (LaTeX booktabs)
  y += 22;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#1E293B';
  ctx.font = `700 18px ${sansFont}`;
  ctx.fillText(`Table 1 | Key Financial Metrics (${payload.enPeriod})`, W / 2, y);
  y += 16;

  const drawRule = (yPos: number, width: number, color = '#0F172A') => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(padX, yPos);
    ctx.lineTo(W - padX, yPos);
    ctx.stroke();
  };

  drawRule(y, 2.2);
  y += 28;
  ctx.font = `700 15px ${monoFont}`;
  ctx.fillStyle = '#64748B';
  ctx.textAlign = 'left';
  ctx.fillText('INDICATOR', padX + 4, y);
  ctx.textAlign = 'right';
  ctx.fillText('OBSERVED VALUE', W - padX - 4, y);
  y += 12;
  drawRule(y, 1.1, '#64748B');

  for (let i = 0; i < payload.table1Rows.length; i += 1) {
    const row = payload.table1Rows[i];
    y += 30;
    ctx.font = `400 19px ${sansFont}`;
    ctx.fillStyle = '#334155';
    ctx.textAlign = 'left';
    ctx.fillText(row.label, padX + 4, y);
    ctx.font = `700 19px ${sansFont}`;
    ctx.fillStyle = row.highlight ? '#00A087' : '#0F172A';
    ctx.textAlign = 'right';
    ctx.fillText(row.value, W - padX - 4, y);
    y += 12;
    if (i < payload.table1Rows.length - 1) {
      drawRule(y, 0.8, '#E2E8F0');
    }
  }
  drawRule(y, 2.2);

  // Table 2 (Categories)
  if (payload.table2Rows.length > 0) {
    y += 42;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1E293B';
    ctx.font = `700 18px ${sansFont}`;
    ctx.fillText(`Table 2 | Expenditure Structure by Category (${payload.enPeriod})`, W / 2, y);
    y += 16;

    drawRule(y, 2.2);
    y += 28;
    ctx.font = `700 15px ${monoFont}`;
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'left';
    ctx.fillText('CATEGORY', padX + 4, y);
    ctx.textAlign = 'center';
    ctx.fillText('n', W - padX - 270, y);
    ctx.textAlign = 'right';
    ctx.fillText('NET', W - padX - 110, y);
    ctx.fillText('SHARE', W - padX - 4, y);
    y += 12;
    drawRule(y, 1.1, '#64748B');

    for (let i = 0; i < payload.table2Rows.length; i += 1) {
      const r = payload.table2Rows[i];
      y += 28;
      ctx.fillStyle = NPG_PALETTE_LIGHT[i % NPG_PALETTE_LIGHT.length];
      ctx.fillRect(padX + 4, y - 13, 12, 12);

      ctx.font = `600 18px ${sansFont}`;
      ctx.fillStyle = '#1E293B';
      ctx.textAlign = 'left';
      ctx.fillText(r.name, padX + 26, y);

      ctx.font = `400 18px ${monoFont}`;
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'center';
      ctx.fillText(String(r.count), W - padX - 270, y);

      ctx.font = `700 18px ${sansFont}`;
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'right';
      ctx.fillText(r.value, W - padX - 110, y);

      ctx.font = `600 18px ${monoFont}`;
      ctx.fillStyle = '#475569';
      ctx.fillText(r.share, W - padX - 4, y);

      y += 12;
      if (i < payload.table2Rows.length - 1) {
        drawRule(y, 0.8, '#E2E8F0');
      }
    }
    drawRule(y, 2.2);
  }

  // 跨模块实证章节（年度白皮书专属）
  for (const sec of wrappedSections) {
    y += 38;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0F172A';
    ctx.font = `700 18px ${sansFont}`;
    ctx.fillText(sec.title, padX, y);
    y += 8;
    drawRule(y, 1.0, '#CBD5E1');
    y += 24;
    ctx.font = `400 18px ${sansFont}`;
    ctx.fillStyle = '#334155';
    for (const lines of sec.wrappedItems) {
      for (const l of lines) {
        ctx.fillText(l, padX + 4, y);
        y += 27;
      }
      y += 6;
    }
  }

  // Keywords
  y += 38;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#475569';
  ctx.font = `italic 700 17px ${serifFont}`;
  ctx.fillText('Keywords: ', padX, y);
  const kwPrefixW = ctx.measureText('Keywords: ').width;
  ctx.font = `400 17px ${sansFont}`;
  ctx.fillStyle = '#64748B';
  ctx.fillText(payload.keywords.join('; '), padX + kwPrefixW, y);

  // Peer Review Decision box
  y += 24;
  const boxH = Math.max(82, verdictLines.length * 28 + 40);
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.roundRect(padX, y, contentW, boxH, 14);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.font = `700 13px ${monoFont}`;
  ctx.fillStyle = '#94A3B8';
  ctx.fillText('PEER REVIEW DECISION', padX + 20, y + 26);

  ctx.font = `400 19px ${sansFont}`;
  ctx.fillStyle = '#334155';
  let vy = y + 54;
  for (const vl of verdictLines) {
    ctx.fillText(vl, padX + 20, vy);
    vy += 28;
  }

  // Verdict badge
  const badgeBg =
    payload.verdictTag === 'Strong Accept'
      ? '#E3F4F0'
      : payload.verdictTag === 'Minor Revision'
        ? '#F1F5F9'
        : '#FDECE9';
  const badgeColor =
    payload.verdictTag === 'Strong Accept'
      ? '#007B68'
      : payload.verdictTag === 'Minor Revision'
        ? '#334155'
        : '#C93B2B';
  ctx.font = `700 16px ${monoFont}`;
  const badgeW = ctx.measureText(payload.verdictTag).width + 28;
  const badgeX = W - padX - badgeW - 18;
  const badgeY = y + (boxH - 36) / 2;
  ctx.fillStyle = badgeBg;
  ctx.beginPath();
  ctx.roundRect(badgeX, badgeY, badgeW, 36, 9);
  ctx.fill();
  ctx.fillStyle = badgeColor;
  ctx.textAlign = 'center';
  ctx.fillText(payload.verdictTag, badgeX + badgeW / 2, badgeY + 24);

  downloadDataUrl(canvas.toDataURL('image/png'), fileName.endsWith('.png') ? fileName : `${fileName}.png`);
  return true;
}
