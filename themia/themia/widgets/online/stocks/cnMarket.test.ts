import { describe, it, expect } from 'vitest';
import {
  mapEastmoneySuggest, parseTencentQuote, parseSinaKline, cnKlineRequest, cnKlineUrl,
  normalizeCnSymbol, cnTradingPhase,
} from './cnMarket.ts';

describe('stocks: A-share market helpers', () => {
  it('maps Eastmoney A-share and index suggestions, dropping other classes', () => {
    const hits = mapEastmoneySuggest({
      QuotationCodeTable: {
        Data: [
          { Code: '600519', Name: '贵州茅台', Classify: 'AStock', QuoteID: '1.600519', SecurityTypeName: '沪A' },
          { Code: '000001', Name: '上证指数', Classify: 'Index', QuoteID: '1.000001', SecurityTypeName: '指数' },
          { Code: '399006', Name: '创业板指', Classify: 'Index', QuoteID: '0.399006', SecurityTypeName: '指数' },
          { Code: '510140', Name: '上证综指ETF华夏', Classify: 'Fund', QuoteID: '1.510140' },
        ],
      },
    });
    expect(hits.map(h => h.symbol)).toEqual(['sh600519', 'sh000001', 'sz399006']);
    expect(hits[0].asset).toBe('equity');
    expect(hits[1].asset).toBe('index');
    expect(hits[0].exchange).toBe('沪A');
  });

  it('returns an empty list for a malformed suggest payload', () => {
    expect(mapEastmoneySuggest(null)).toEqual([]);
    expect(mapEastmoneySuggest({ QuotationCodeTable: {} })).toEqual([]);
  });

  it('parses a Tencent quote line into price and percent change', () => {
    const text = 'v_sh600519="1~贵州茅台~600519~1512.00~1514.02~1508.00~23910~12543~11366~~~~~~20261217150055~-2.02~-0.13~";';
    const q = parseTencentQuote(text);
    expect(q).not.toBeNull();
    expect(q!.price).toBeCloseTo(1512);
    expect(q!.prevClose).toBeCloseTo(1514.02);
    expect(q!.change).toBeCloseTo(((1512 - 1514.02) / 1514.02) * 100, 5);
  });

  it('rejects an empty or malformed Tencent quote', () => {
    expect(parseTencentQuote('v_sh600519="";')).toBeNull();
    expect(parseTencentQuote('not a quote')).toBeNull();
  });

  it('carries the instrument name and last-print timestamp when present', () => {
    const q = parseTencentQuote(
      'v_sh600519="1~贵州茅台~600519~1512.00~1514.02~1508.00~23910~12543~11366~~~~~~20261217150055~-2.02~-0.13~";',
    );
    expect(q!.name).toBe('贵州茅台');
    expect(q!.at).toBe(Date.parse('2026-12-17T15:00:55+08:00') / 1000);
  });

  it('normalizes a bare A-share code to its venue prefix', () => {
    expect(normalizeCnSymbol('600519')).toBe('sh600519');
    expect(normalizeCnSymbol(' 000001 ')).toBe('sz000001');
    expect(normalizeCnSymbol('399006')).toBe('sz399006');
    expect(normalizeCnSymbol('688981')).toBe('sh688981');
    expect(normalizeCnSymbol('430047')).toBe('bj430047');
    expect(normalizeCnSymbol('sh000001')).toBe('sh000001');
    expect(normalizeCnSymbol('AAPL')).toBe('AAPL');
    expect(normalizeCnSymbol('')).toBe('');
  });

  it('derives the A-share session phase from the quote date, not a holiday calendar', () => {
    const at = Date.parse('2026-12-17T10:00:00+08:00');
    // Same trading day, inside the morning window.
    expect(cnTradingPhase(at / 1000, Date.parse('2026-12-17T10:20:00+08:00'))).toBe('open');
    // Lunch break.
    expect(cnTradingPhase(at / 1000, Date.parse('2026-12-17T12:00:00+08:00'))).toBe('closed');
    // After the close.
    expect(cnTradingPhase(at / 1000, Date.parse('2026-12-17T16:00:00+08:00'))).toBe('closed');
    // Quote from a previous day: a holiday/weekend looks exactly like this.
    expect(cnTradingPhase(at / 1000, Date.parse('2026-12-18T10:20:00+08:00'))).toBe('closed');
    // Saturday.
    expect(cnTradingPhase(Date.parse('2026-12-19T10:00:00+08:00') / 1000, Date.parse('2026-12-19T10:20:00+08:00'))).toBe('closed');
    // No timestamp: unknown, never "closed".
    expect(cnTradingPhase(undefined, Date.parse('2026-12-17T10:20:00+08:00'))).toBe('unknown');
  });

  it('parses Sina kline rows into closes and epoch seconds', () => {
    const json = JSON.stringify([
      { day: '2026-11-05', open: '1446.700', close: '1452.000' },
      { day: '2026-12-17 13:25:00', open: '1510.010', close: '1510.500' },
    ]);
    const { closes, times } = parseSinaKline(json);
    expect(closes).toEqual([1452, 1510.5]);
    expect(times[0]).toBe(Date.parse('2026-11-05T00:00:00+08:00') / 1000);
    expect(times[1]).toBe(Date.parse('2026-12-17T13:25:00+08:00') / 1000);
  });

  it('tolerates empty/garbage kline responses', () => {
    expect(parseSinaKline('')).toEqual({ closes: [], times: [] });
    expect(parseSinaKline('null')).toEqual({ closes: [], times: [] });
  });

  it('picks a bar size per range and builds an encoded URL', () => {
    expect(cnKlineRequest('1d').scale).toBe(5);
    expect(cnKlineRequest('1y').scale).toBe(240);
    expect(cnKlineUrl('sh600519', '1mo')).toContain('symbol=sh600519');
    expect(cnKlineUrl('sh600519', '1mo')).toContain('scale=240');
  });
});
