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
  price: number;
  prevClose: number;
  /** Percent change vs previous close. */
  change: number;
  /** Instrument name as the quote line carries it (empty when absent). */
  name?: string;
  /** Timestamp of the last print, epoch seconds (absent when unparseable). */
  at?: number;
}

/** Tencent's timestamp is a `YYYYMMDDHHMMSS` wall clock in Asia/Shanghai. */
function parseCnStamp(raw: string | undefined): number | undefined {
  if (!raw || !/^\d{14}$/.test(raw)) return undefined;
  const y = Number(raw.slice(0, 4));
  const mo = Number(raw.slice(4, 6));
  const d = Number(raw.slice(6, 8));
  const h = Number(raw.slice(8, 10));
  const mi = Number(raw.slice(10, 12));
  const s = Number(raw.slice(12, 14));
  // China Standard Time is a fixed UTC+8, no DST — Date.UTC minus 8 hours is
  // exact and avoids depending on the viewer's own zone.
  const ms = Date.UTC(y, mo - 1, d, h - 8, mi, s);
  const check = new Date(ms + 8 * 3600_000);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return undefined;
  }
  return Math.floor(ms / 1000);
}

/**
 * Parse a Tencent `qt.gtimg.cn` quote line:
 *   v_sh600519="1~贵州茅台~600519~1512.00~1514.02~1508.00~...";
 * Field 1 is the name, field 3 the last price, field 4 the previous close.
 * The last-print timestamp sits at a variable index (Tencent shortens the
 * bid/ask run for some instruments), so it is found by shape, not offset.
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
  const quote: CnQuote = { price, prevClose, change };
  const name = (f[1] ?? '').trim();
  if (name) quote.name = name;
  const stamp = f.find((field) => /^\d{14}$/.test(field));
  const at = parseCnStamp(stamp);
  if (at !== undefined) quote.at = at;
  return quote;
}

// ── Symbol entry + trading phase ──────────────────────────────────────────

/**
 * Normalize a hand-typed A-share code to Tencent's prefixed form, so a user can
 * paste `600519` instead of knowing the venue prefix. A bare 6-digit code is
 * routed by its own range: 6/9/5 → Shanghai (main board, STAR, funds), 4/8/92 →
 * Beijing, everything else → Shenzhen. Codes already prefixed, and anything
 * that is not six digits, pass through untouched.
 */
export function normalizeCnSymbol(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, '');
  const lower = trimmed.toLowerCase();
  if (/^(sh|sz|bj)\d{6}$/.test(lower)) return lower;
  if (!/^\d{6}$/.test(trimmed)) return trimmed;
  if (/^(4|8|92)/.test(trimmed)) return `bj${trimmed}`;
  if (/^(6|9|5)/.test(trimmed)) return `sh${trimmed}`;
  return `sz${trimmed}`;
}

/** Shanghai wall-clock parts from an absolute instant. */
function shanghaiParts(ms: number): { date: string; dow: number; minutes: number } {
  const d = new Date(ms + 8 * 3600_000);
  const date = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
  return { date, dow: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/**
 * Best-effort session state for an A-share quote, from the last print's own
 * timestamp. There is no holiday calendar in the widget, but a quote whose date
 * is not today already proves the exchange is not trading (weekends and
 * holidays look exactly like this), which is why the quote timestamp is a
 * better signal than a hardcoded weekday clock. `unknown` when the payload
 * carried no usable timestamp — never rendered as "closed".
 */
export function cnTradingPhase(
  quoteAtSec: number | undefined,
  nowMs: number,
): 'open' | 'closed' | 'unknown' {
  if (typeof quoteAtSec !== 'number' || !Number.isFinite(quoteAtSec)) return 'unknown';
  const at = shanghaiParts(quoteAtSec * 1000);
  const now = shanghaiParts(nowMs);
  if (at.date !== now.date) return 'closed';
  if (now.dow === 0 || now.dow === 6) return 'closed';
  const morning = now.minutes >= 9 * 60 + 30 && now.minutes < 11 * 60 + 30;
  const afternoon = now.minutes >= 13 * 60 && now.minutes < 15 * 60;
  return morning || afternoon ? 'open' : 'closed';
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
