import { tradesRepository } from '../repositories/trades.repository.js';
import { aiService } from './ai.service.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const CACHE_TTL_MS = 30 * 1000;
const quoteCache = new Map();
const tickerAliasCache = new Map();

const GOOGLE_INDEX_TICKERS = {
  NIFTY: 'NIFTY_50:INDEXNSE',
  NIFTY50: 'NIFTY_50:INDEXNSE',
  'NIFTY 50': 'NIFTY_50:INDEXNSE',
  NIFTY_50: 'NIFTY_50:INDEXNSE',
  BANKNIFTY: 'NIFTY_BANK:INDEXNSE',
  NIFTYBANK: 'NIFTY_BANK:INDEXNSE',
  'BANK NIFTY': 'NIFTY_BANK:INDEXNSE',
  NIFTY_BANK: 'NIFTY_BANK:INDEXNSE',
  SENSEX: 'SENSEX:INDEXBOM',
};

const COMPANY_TICKER_ALIASES = {
  'NARAYANA HRIDAYALAYA': 'NH',
  'ONE 97': 'PAYTM',
  'ONE97': 'PAYTM',
  'ONE 97 COMMUNICATIONS': 'PAYTM',
  'ONE97 COMMUNICATIONS': 'PAYTM',
  'BALRAMPUR CHINI': 'BALRAMCHIN',
  'BALRAMPUR CHINI MILLS': 'BALRAMCHIN',
  'TATA CONSULTANCY SERVICES': 'TCS',
  'RELIANCE INDUSTRIES': 'RELIANCE',
  'SUZLON ENERGY': 'SUZLON',
  'HDFC BANK': 'HDFCBANK',
  'ICICI BANK': 'ICICIBANK',
  'STATE BANK OF INDIA': 'SBIN',
  'INFOSYS': 'INFY',
  'LARSEN & TOUBRO': 'LT',
  'LARSEN AND TOUBRO': 'LT',
  'BHARTI AIRTEL': 'BHARTIARTL',
  'BAJAJ FINANCE': 'BAJFINANCE',
  'ASIAN PAINTS': 'ASIANPAINT',
  'AXIS BANK': 'AXISBANK',
  'KOTAK MAHINDRA BANK': 'KOTAKBANK',
  'MARUTI SUZUKI': 'MARUTI',
  'MARUTI SUZUKI INDIA': 'MARUTI',
  'HINDUSTAN UNILEVER': 'HINDUNILVR',
  'SUN PHARMA': 'SUNPHARMA',
  'SUN PHARMACEUTICAL': 'SUNPHARMA',
  'SUN PHARMACEUTICAL INDUSTRIES': 'SUNPHARMA',
  'ZOMATO': 'ETERNAL',
};

function normalizeCompanyName(symbol) {
  return String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '')
    .replace(/[.,]+/g, ' ')
    .replace(/\b(LIMITED|LTD|PVT|PRIVATE|INC|CORP)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function candidateGoogleTickers(symbol, exchange = 'NSE') {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
  if (!clean || clean === 'PENDING') return [];
  if (GOOGLE_INDEX_TICKERS[clean]) return [GOOGLE_INDEX_TICKERS[clean]];
  if (clean.includes(':')) return [clean];

  const normalized = normalizeCompanyName(clean);
  if (GOOGLE_INDEX_TICKERS[normalized]) return [GOOGLE_INDEX_TICKERS[normalized]];

  const resolved = COMPANY_TICKER_ALIASES[normalized] || clean;
  if (/\s/.test(resolved)) return [];
  return exchange === 'BSE' ? [`${resolved}:BOM`, `${resolved}:NSE`] : [`${resolved}:NSE`, `${resolved}:BOM`];
}

function parseNumericPrice(raw) {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).replace(/[^0-9.-]/g, '');
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function findGoogleQuoteNode(node, expectedSym) {
  if (!Array.isArray(node)) return null;
  if (
    Array.isArray(node[1]) &&
    String(node[1][0] || '').toUpperCase() === expectedSym &&
    Array.isArray(node[5]) &&
    Number.isFinite(Number(node[5][0])) &&
    Number(node[5][0]) > 0
  ) {
    return {
      price: Number(node[5][0]),
      change: Number.isFinite(Number(node[5][1])) ? Number(node[5][1]) : null,
      change_percent: Number.isFinite(Number(node[5][2])) ? Number(node[5][2]) : null,
      prevClose: Number.isFinite(Number(node[7])) && Number(node[7]) > 0 ? Number(node[7]) : null,
      currency: typeof node[4] === 'string' && node[4] ? node[4] : 'INR',
    };
  }
  for (const child of node) {
    if (Array.isArray(child)) {
      const found = findGoogleQuoteNode(child, expectedSym);
      if (found) return found;
    }
  }
  return null;
}

export function parseGoogleFinanceHtml(html, ticker) {
  if (!html || typeof html !== 'string') return null;
  const expectedSym = String(ticker || '').split(':')[0].toUpperCase();

  let price = null;
  let prevClose = null;
  let change = null;
  let change_percent = null;
  let currency = 'INR';

  // 1. Parse Google Finance embedded AF_initDataCallback quote payload (ds:2 / ds:10 / ds:8)
  const cbRegex = /AF_initDataCallback\(\{key:\s*'ds:\d+'[\s\S]*?data:([\s\S]*?),\s*sideChannel:/g;
  let cbMatch;
  while ((cbMatch = cbRegex.exec(html)) !== null) {
    try {
      const data = JSON.parse(cbMatch[1]);
      const found = findGoogleQuoteNode(data, expectedSym);
      if (found) {
        price = found.price;
        change = found.change;
        change_percent = found.change_percent;
        prevClose = found.prevClose;
        currency = found.currency;
        break;
      }
    } catch {
      // skip non-JSON callback blocks
    }
  }

  // 2. Fallback: data-last-price attribute if present
  if (!price) {
    const tagRegex = /<[^>]*\bdata-last-price="([0-9]+(?:\.[0-9]+)?)"[^>]*>/gi;
    let m;
    while ((m = tagRegex.exec(html)) !== null) {
      const tag = m[0];
      const sourceMatch = tag.match(/\bdata-source="([^"]+)"/i);
      if (sourceMatch && sourceMatch[1].toUpperCase() === expectedSym) {
        price = Number(m[1]);
        const prevMatch = tag.match(/\bdata-previous-close="([0-9]+(?:\.[0-9]+)?)"/i);
        if (prevMatch) prevClose = Number(prevMatch[1]);
        const currMatch = tag.match(/\bdata-currency-code="([A-Z]{3})"/i);
        if (currMatch) currency = currMatch[1];
        break;
      }
    }
  }

  // 3. Fallback: Google Finance headline DOM element
  if (!price) {
    const headlineMatch = html.match(/<div[^>]*class="[^"]*\bYMlKec\s+fxKbKc\b[^"]*"[^>]*>([^<]+)<\/div>/i);
    if (headlineMatch) {
      price = parseNumericPrice(headlineMatch[1]);
    }
  }

  if (!Number.isFinite(price) || price <= 0) return null;

  if (!Number.isFinite(prevClose) || prevClose <= 0) {
    const prevRowMatch = html.match(
      /Previous close[\s\S]{0,250}?<div[^>]*class="[^"]*\bP6K39c\b[^"]*"[^>]*>([^<]+)<\/div>/i
    );
    if (prevRowMatch) {
      prevClose = parseNumericPrice(prevRowMatch[1]);
    }
  }

  const validPrev =
    Number.isFinite(prevClose) && prevClose > 0
      ? round2(prevClose)
      : Number.isFinite(change)
      ? round2(price - change)
      : null;
  const computedChange =
    Number.isFinite(change) ? round2(change) : validPrev ? round2(price - validPrev) : null;
  const computedPct =
    Number.isFinite(change_percent)
      ? round2(change_percent)
      : validPrev
      ? round2(((price - validPrev) / validPrev) * 100)
      : null;

  return {
    ticker,
    price: round2(price),
    prev_close: validPrev,
    change: computedChange,
    change_percent: computedPct,
    currency,
    source: 'Google Finance',
  };
}

async function fetchGoogleFinanceQuote(ticker) {
  const [symPart, exPart] = String(ticker).split(':');
  const encodedTicker = exPart
    ? `${encodeURIComponent(symPart)}:${encodeURIComponent(exPart)}`
    : encodeURIComponent(symPart);
  const url = `https://www.google.com/finance/quote/${encodedTicker}?hl=en`;
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'en-IN,en;q=0.9',
    },
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) return null;
  const html = await res.text();
  return parseGoogleFinanceHtml(html, ticker);
}

export function computeLivePortfolioSnapshot({ trades = [], quotesByKey = {} }) {
  const byTradeId = {};
  const stockMap = new Map();

  let openInvested = 0;
  let openQuotedInvested = 0;
  let openCurrentValue = 0;
  let totalUnrealizedPnl = 0;
  let totalRealizedPnl = 0;
  let openPositions = 0;
  let quotedOpenPositions = 0;

  for (const t of trades) {
    const ex = (t.exchange || 'NSE').toUpperCase();
    const sym = String(t.symbol || '').trim().toUpperCase();
    if (!sym || sym === 'PENDING') continue;

    const key = `${ex}:${sym}`;
    const q = quotesByKey[key] || null;
    const cmp = q?.price ?? null;
    const entry = t.entry_price !== null && t.entry_price !== undefined ? Number(t.entry_price) : null;
    const qty = t.position_size !== null && t.position_size !== undefined ? Number(t.position_size) : 0;
    const invested =
      t.invested_amount !== null && t.invested_amount !== undefined
        ? Number(t.invested_amount)
        : entry !== null && qty > 0
        ? round2(entry * qty)
        : 0;

    if (!stockMap.has(key)) {
      stockMap.set(key, {
        exchange: ex,
        symbol: sym,
        trades_count: 0,
        open_count: 0,
        open_qty: 0,
        open_invested: 0,
        open_weighted_entry_sum: 0,
        cmp,
        day_change_pct: q?.change_percent ?? null,
        source: q?.source ?? null,
        current_value: 0,
        unrealized_pnl: 0,
        realized_pnl: 0,
      });
    }
    const st = stockMap.get(key);
    st.trades_count += 1;

    if (t.result === 'open') {
      openPositions += 1;
      st.open_count += 1;
      st.open_qty = round2(st.open_qty + qty);
      st.open_invested = round2(st.open_invested + invested);
      if (entry !== null && qty > 0) {
        st.open_weighted_entry_sum += entry * qty;
      }
      openInvested = round2(openInvested + invested);

      let livePnl = null;
      let livePnlPct = null;
      let curVal = null;
      if (cmp !== null && entry !== null && qty > 0) {
        curVal = round2(cmp * qty);
        livePnl = round2((t.direction === 'short' ? entry - cmp : cmp - entry) * qty);
        livePnlPct = invested > 0 ? round2((livePnl / invested) * 100) : null;
        quotedOpenPositions += 1;
        openQuotedInvested = round2(openQuotedInvested + invested);
        openCurrentValue = round2(openCurrentValue + curVal);
        totalUnrealizedPnl = round2(totalUnrealizedPnl + livePnl);
        st.current_value = round2(st.current_value + curVal);
        st.unrealized_pnl = round2(st.unrealized_pnl + livePnl);
      }

      byTradeId[t.id] = {
        id: t.id,
        exchange: ex,
        symbol: sym,
        direction: t.direction,
        entry_price: entry,
        stop_loss: t.stop_loss !== null ? Number(t.stop_loss) : null,
        take_profit: t.take_profit !== null ? Number(t.take_profit) : null,
        quantity: qty,
        cmp,
        day_change_pct: q?.change_percent ?? null,
        source: q?.source ?? null,
        current_value: curVal,
        live_pnl: livePnl,
        live_pnl_pct: livePnlPct,
      };
    } else {
      const realized = Number(t.pnl || 0);
      totalRealizedPnl = round2(totalRealizedPnl + realized);
      st.realized_pnl = round2(st.realized_pnl + realized);

      byTradeId[t.id] = {
        id: t.id,
        exchange: ex,
        symbol: sym,
        direction: t.direction,
        entry_price: entry,
        quantity: qty,
        cmp: null,
        day_change_pct: null,
        source: null,
        current_value: null,
        live_pnl: round2(realized),
        live_pnl_pct: invested > 0 ? round2((realized / invested) * 100) : null,
      };
    }
  }

  const byStock = [...stockMap.values()]
    .map((st) => {
      const hasOpen = st.open_count > 0;
      const avgEntry = st.open_qty > 0 ? round2(st.open_weighted_entry_sum / st.open_qty) : null;
      const totalPnl = round2(st.unrealized_pnl + st.realized_pnl);
      const unrealizedPct =
        st.open_invested > 0 && hasOpen && st.cmp !== null
          ? round2((st.unrealized_pnl / st.open_invested) * 100)
          : null;
      return {
        exchange: st.exchange,
        symbol: st.symbol,
        trades_count: st.trades_count,
        open_count: st.open_count,
        open_qty: st.open_qty,
        avg_entry: avgEntry,
        open_invested: st.open_invested,
        cmp: hasOpen ? st.cmp : null,
        day_change_pct: hasOpen ? st.day_change_pct : null,
        source: hasOpen ? st.source : null,
        current_value: hasOpen ? st.current_value : null,
        unrealized_pnl: st.unrealized_pnl,
        realized_pnl: st.realized_pnl,
        total_pnl: totalPnl,
        unrealized_pct: unrealizedPct,
      };
    })
    .sort((a, b) => b.open_count - a.open_count || Math.abs(b.total_pnl) - Math.abs(a.total_pnl));

  return {
    byTradeId,
    byStock,
    totals: {
      open_positions: openPositions,
      quoted_open_positions: quotedOpenPositions,
      open_invested: openInvested,
      open_current_value: openCurrentValue,
      total_unrealized_pnl: totalUnrealizedPnl,
      open_unrealized_pct:
        openQuotedInvested > 0 ? round2((totalUnrealizedPnl / openQuotedInvested) * 100) : null,
      total_realized_pnl: totalRealizedPnl,
      net_combined_pnl: round2(totalUnrealizedPnl + totalRealizedPnl),
    },
  };
}

async function resolveCompanyTickerFromSearch(symbol, exchange = 'NSE') {
  const query = normalizeCompanyName(symbol);
  if (!query) return null;
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=6&newsCount=0`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const quotes = Array.isArray(data?.quotes) ? data.quotes : [];
    const preferSuffix = exchange === 'BSE' ? '.BO' : '.NS';
    const picked =
      quotes.find((q) => String(q.symbol || '').toUpperCase().endsWith(preferSuffix)) ||
      quotes.find((q) => /\.(NS|BO)$/i.test(String(q.symbol || '')));
    if (!picked?.symbol) return null;
    const symUp = String(picked.symbol).toUpperCase();
    const ex = symUp.endsWith('.BO') ? 'BOM' : 'NSE';
    return `${symUp.replace(/\.(NS|BO)$/i, '')}:${ex}`;
  } catch {
    return null;
  }
}

export const marketService = {
  getQuote: async (symbol, exchange = 'NSE', { force = false } = {}) => {
    const ex = String(exchange || 'NSE').toUpperCase();
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym || sym === 'PENDING') return null;

    const cacheKey = `${ex}:${sym}`;
    const cached = quoteCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.quote;
    }

    let quote = null;
    const cachedAlias = tickerAliasCache.get(cacheKey);
    const tickers = [
      ...(cachedAlias ? [cachedAlias] : []),
      ...candidateGoogleTickers(sym, ex),
    ];

    for (const ticker of [...new Set(tickers)]) {
      try {
        quote = await fetchGoogleFinanceQuote(ticker);
        if (quote) break;
      } catch {
        // try next exchange suffix
      }
    }

    if (!quote) {
      const resolvedTicker = await resolveCompanyTickerFromSearch(sym, ex);
      if (resolvedTicker) {
        try {
          quote = await fetchGoogleFinanceQuote(resolvedTicker);
          if (quote) tickerAliasCache.set(cacheKey, resolvedTicker);
        } catch {
          // fall back to AI Search
        }
      }
    }

    if (!quote) {
      quote = await aiService.fetchLiveQuoteWithAI(sym, ex);
    }

    if (quote) {
      quoteCache.set(cacheKey, { quote, fetchedAt: Date.now() });
    }
    return quote;
  },

  getLivePortfolioPnl: async (
    userId,
    {
      includeAiSummary = false,
      force = false,
      range,
      from,
      to,
      symbol,
      setup,
      exchange,
      search = '',
    } = {}
  ) => {
    const trades = await tradesRepository.findFilteredFullAsc({
      userId,
      range,
      from,
      to,
      symbol,
      setup,
      exchange,
      search,
    });

    const pairs = new Map();
    for (const t of trades) {
      if (t.result !== 'open') continue;
      const ex = (t.exchange || 'NSE').toUpperCase();
      const sym = String(t.symbol || '').trim().toUpperCase();
      if (!sym || sym === 'PENDING') continue;
      const key = `${ex}:${sym}`;
      if (!pairs.has(key)) pairs.set(key, { key, symbol: sym, exchange: ex });
    }

    const entries = [...pairs.values()];
    const quoteResults = await Promise.all(
      entries.map(async (item) => [
        item.key,
        await marketService.getQuote(item.symbol, item.exchange, { force }),
      ])
    );
    const quotesByKey = Object.fromEntries(quoteResults);

    const snapshot = computeLivePortfolioSnapshot({ trades, quotesByKey });
    let ai_summary = null;
    if (includeAiSummary) {
      const openTrades = Object.values(snapshot.byTradeId).filter((x) => {
        const orig = trades.find((t) => t.id === x.id);
        return orig?.result === 'open';
      });
      ai_summary = await aiService.summarizeLiveMarketPnl({
        stocks: snapshot.byStock,
        openTrades,
      });
    }

    return {
      ...snapshot,
      quotes: quotesByKey,
      ai_summary,
      fetched_at: new Date().toISOString(),
    };
  },
};
