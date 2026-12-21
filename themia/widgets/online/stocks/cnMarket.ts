// A-share (Shanghai/Shenzhen/Beijing) market data helpers.
//
// Yahoo Finance is unreachable from mainland China, so A-share search, quotes
// and candles use domestic providers instead:
// - search: Eastmoney's public suggest endpoint (UTF-8 JSON)
// - quote:  Tencent qt.gtimg.cn (GBK text, numeric fields are ASCII)
// - candles: Sina's CN_MarketData.getKLineData (UTF-8 JSON)

import type { AssetClass } from './instrument.ts';

export interface CnSearchHit {
  symbol: string;
  name: string;
  asset: AssetClass;
  exchange?: string;
}

interface EastmoneySuggestion {
  Code?: string;
  Name?: string;
  Classify?: string;
  QuoteID?: string;
  SecurityTypeName?: string;
}

/** Map Eastmoney's suggest payload to search hits (A-shares + indices only). */
export function mapEastmoneySuggest(payload: unknown): CnSearchHit[] {
  const table = (payload as { QuotationCodeTable?: { Data?: EastmoneySuggestion[] } } | null)
    ?.QuotationCodeTable?.Data;
  if (!Array.isArray(table)) return [];
  const out: CnSearchHit[] = [];
  for (const it of table) {
    const code = it.Code ?? '';
    const classify = it.Classify ?? '';
    if (!code || (classify !== 'AStock' && classify !== 'Index')) continue;
    const market = (it.QuoteID ?? '').split('.')[0];
    // Eastmoney: 1 = Shanghai, 0 = Shenzhen/Beijing. Beijing codes start with
    // 4, 8 or 92 and use the `bj` prefix on Tencent's quote endpoint.
    const prefix = market === '1' ? 'sh' : (/^(4|8|92)/.test(code) ? 'bj' : 'sz');
    out.push({
      symbol: `${prefix}${code}`,
      name: it.Name || code,
      asset: classify === 'Index' ? 'index' : 'equity',
      exchange: it.SecurityTypeName,
    });
    if (out.length >= 8) break;
  }
  return out;
}

export interface CnQuote {
  name?: string;
  /** Last quote time as epoch seconds; absent on malformed payloads. */
  quoteTime?: number;
  price: number;
  prevClose: number;
  /** Percent change vs previous close. */
  change: number;
}

/** Normalize a bare A-share code or an sh/sz/bj-prefixed symbol. */
export function normalizeCnSymbol(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  const match = s.match(/^(?:(sh|sz|bj))?\s*(\d{6})$/);
  if (!match) return null;
  const [, explicit, code] = match;
  if (explicit) return `${explicit}${code}`;
  if (/^(60|68)/.test(code)) return `sh${code}`;
  if (/^(4|8|92)/.test(code)) return `bj${code}`;
  if (/^(00|30)/.test(code)) return `sz${code}`;
  return null;
}

/** A-share regular sessions, evaluated against both the last quote date and
 * the current Beijing clock. No holiday is invented by the local weekday. */
export function cnTradingPhase(nowMs: number, quoteTime?: number): 'open' | 'closed' | 'unknown' {
  if (!quoteTime) return 'unknown';
  const now = new Date(nowMs + 8 * 3600_000);
  const quote = new Date(quoteTime * 1000 + 8 * 3600_000);
  const today = now.toISOString().slice(0, 10);
  const quoteDay = quote.toISOString().slice(0, 10);
  const day = now.getUTCDay();
  if (day === 0 || day === 6 || quoteDay !== today) return 'closed';
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const morning = minutes >= 570 && minutes < 690;
  const afternoon = minutes >= 780 && minutes < 900;
  return morning || afternoon ? 'open' : 'closed';
}

/**
 * Parse a Tencent `qt.gtimg.cn` quote line:
 *   v_sh600519="1~贵州茅台~600519~1512.00~1514.02~1508.00~...";
 * Field 3 is the last price, field 4 the previous close.
 */
export function parseTencentQuote(text: string): CnQuote | null {
  const m = text.match(/="([^"]*)"/);
  if (!m) return null;
  const f = m[1].split('~');
  if (f.length < 6) return null;
  const price = Number(f[3]);
  const prevClose = Number(f[4]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const rawChange = Number(f[32]);
  const change = prevClose > 0
    ? ((price - prevClose) / prevClose) * 100
    : (Number.isFinite(rawChange) ? rawChange : 0);
  const stampText = /^\d{14}$/.test(f[30] ?? '')
    ? f[30]
    : f.find(value => /^(19|20)\d{12}$/.test(value));
  const stamp = stampText
    ? Date.UTC(Number(stampText.slice(0, 4)), Number(stampText.slice(4, 6)) - 1, Number(stampText.slice(6, 8)), Number(stampText.slice(8, 10)) - 8, Number(stampText.slice(10, 12)), Number(stampText.slice(12, 14))) / 1000
    : NaN;
  return {
    name: f[1]?.trim() || undefined,
    quoteTime: Number.isFinite(stamp) ? stamp : undefined,
    price,
    prevClose,
    change,
  };
}

interface SinaBar {
  day?: string;
  close?: string;
}

/** Parse Sina kline JSON into close prices + epoch-second timestamps. */
export function parseSinaKline(text: string): { closes: number[]; times: number[] } {
  const closes: number[] = [];
  const times: number[] = [];
  let bars: SinaBar[];
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) return { closes, times };
    bars = parsed as SinaBar[];
  } catch {
    return { closes, times };
  }
  for (const b of bars) {
    const close = Number(b.close);
    const day = b.day ?? '';
    const iso = day.includes(' ') ? day.replace(' ', 'T') : `${day}T00:00:00`;
    const t = Date.parse(`${iso}+08:00`) / 1000;
    if (Number.isFinite(close) && Number.isFinite(t)) {
      closes.push(close);
      times.push(t);
    }
  }
  return { closes, times };
}

/** Bar size + sample count per widget range, tuned to Sina's kline API. */
export function cnKlineRequest(range: string): { scale: number; datalen: number } {
  switch (range) {
    case '1d':   return { scale: 5, datalen: 48 };    // 5-minute bars, one session
    case '5d':   return { scale: 15, datalen: 80 };   // 15-minute bars, five sessions
    case '1mo':  return { scale: 240, datalen: 22 };
    case '3mo':  return { scale: 240, datalen: 66 };
    case '6mo':  return { scale: 240, datalen: 132 };
    case '1y':   return { scale: 240, datalen: 250 };
    case '2y':   return { scale: 240, datalen: 500 };
    case '5y':   return { scale: 240, datalen: 1200 };
    case '10y':  return { scale: 240, datalen: 2400 };
    default:     return { scale: 5, datalen: 48 };
  }
}

export function cnKlineUrl(symbol: string, range: string): string {
  const { scale, datalen } = cnKlineRequest(range);
  return `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${encodeURIComponent(symbol)}&scale=${scale}&ma=no&datalen=${datalen}`;
}
