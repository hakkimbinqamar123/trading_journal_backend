import {
  assertUserId,
  forUser,
  serializeTrade,
  toNumber,
  toPrismaDateTime,
} from '../config/db.js';

const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90 };
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function buildTradeWhere({ userId, range, from, to, symbol, setup, exchange, result, search } = {}) {
  const where = {
    user_id: assertUserId(userId),
  };
  if (result) {
    where.result = String(result);
  }
  const cleanSymbol = symbol ? String(symbol).trim().toUpperCase() : '';
  const cleanSearch = search ? String(search).trim().toUpperCase() : '';
  if (cleanSymbol && cleanSearch) {
    where.AND = [{ symbol: cleanSymbol }, { symbol: { contains: cleanSearch } }];
  } else if (cleanSymbol) {
    where.symbol = cleanSymbol;
  } else if (cleanSearch) {
    where.symbol = { contains: cleanSearch };
  }
  if (exchange) {
    where.exchange = String(exchange).trim().toUpperCase();
  }
  if (setup) {
    if (setup === '(none)') {
      where.OR = [{ setup: null }, { setup: '' }];
    } else {
      where.setup = String(setup);
    }
  }

  const tradedAtFilter = {};
  if (range && RANGE_DAYS[range]) {
    tradedAtFilter.gte = new Date(Date.now() + IST_OFFSET_MS - RANGE_DAYS[range] * 86400000);
  } else if (range === 'ytd') {
    const istNow = new Date(Date.now() + IST_OFFSET_MS);
    tradedAtFilter.gte = new Date(Date.UTC(istNow.getUTCFullYear(), 0, 1, 0, 0, 0));
  }
  if (from) {
    tradedAtFilter.gte = toPrismaDateTime(`${String(from).slice(0, 10)} 00:00:00`);
  }
  if (to) {
    tradedAtFilter.lte = toPrismaDateTime(`${String(to).slice(0, 10)} 23:59:59`);
  }
  if (Object.keys(tradedAtFilter).length > 0) {
    where.traded_at = tradedAtFilter;
  }

  return where;
}

const DATE_FIELDS = new Set(['traded_at', 'sell_at', 'ai_analyzed_at']);
const NUM_FIELDS = new Set([
  'user_id',
  'entry_price',
  'exit_price',
  'stop_loss',
  'initial_stop_loss',
  'take_profit',
  'position_size',
  'invested_amount',
  'risk_amount',
  'balance_amount',
  'brokerage',
  'pnl',
]);

function prepareTradeWriteData(data = {}) {
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (DATE_FIELDS.has(k)) {
      out[k] = v === null || v === '' ? null : toPrismaDateTime(v);
    } else if (NUM_FIELDS.has(k)) {
      out[k] = v === null || v === '' ? null : toNumber(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export const tradesRepository = {
  getStats: async (userId, { search } = {}) => {
    const uid = assertUserId(userId);
    const where = buildTradeWhere({ userId: uid, search });
    where.result = { not: 'open' };
    const closedRows = await forUser(uid).trade.findMany({
      where,
      select: { result: true, pnl: true, setup: true },
    });

    let wins = 0;
    let losses = 0;
    let totalPnl = 0;
    let winSum = 0;
    let lossSum = 0;
    const setupMap = new Map();

    for (const r of closedRows) {
      const pnl = Number(r.pnl || 0);
      totalPnl += pnl;
      if (r.result === 'win') {
        wins += 1;
        winSum += pnl;
      } else if (r.result === 'loss') {
        losses += 1;
        lossSum += pnl;
      }
      const key = r.setup || '(none)';
      if (!setupMap.has(key)) {
        setupMap.set(key, { setup: key, total: 0, wins: 0, total_pnl: 0 });
      }
      const grp = setupMap.get(key);
      grp.total += 1;
      if (r.result === 'win') grp.wins += 1;
      grp.total_pnl += pnl;
    }

    return {
      overall: {
        total: closedRows.length,
        wins,
        losses,
        total_pnl: totalPnl,
        avg_win: wins ? winSum / wins : null,
        avg_loss: losses ? lossSum / losses : null,
      },
      bySetup: [...setupMap.values()].sort((a, b) => b.total_pnl - a.total_pnl),
    };
  },

  findFilteredForDashboard: async (filters = {}) => {
    const uid = assertUserId(filters.userId);
    const rows = await forUser(uid).trade.findMany({
      where: buildTradeWhere(filters),
      select: {
        id: true,
        exchange: true,
        symbol: true,
        segment: true,
        direction: true,
        timeframe: true,
        traded_at: true,
        sell_at: true,
        entry_price: true,
        exit_price: true,
        stop_loss: true,
        take_profit: true,
        position_size: true,
        invested_amount: true,
        risk_amount: true,
        risk_reward_ratio: true,
        balance_amount: true,
        brokerage: true,
        pnl: true,
        result: true,
        setup: true,
        emotions: true,
        screenshot_path: true,
        screenshot_paths: true,
        ai_analysis: true,
      },
      orderBy: [{ traded_at: 'asc' }, { id: 'asc' }],
    });
    return rows.map(serializeTrade);
  },

  findFilteredFullAsc: async (filters = {}) => {
    const uid = assertUserId(filters.userId);
    const rows = await forUser(uid).trade.findMany({
      where: buildTradeWhere(filters),
      orderBy: [{ traded_at: 'asc' }, { id: 'asc' }],
    });
    return rows.map(serializeTrade);
  },

  findDistinctFilters: async (userId) => {
    const uid = assertUserId(userId);
    const db = forUser(uid);
    const [symbolRows, setupRows] = await Promise.all([
      db.trade.findMany({
        where: { user_id: uid },
        distinct: ['symbol'],
        select: { symbol: true },
        orderBy: { symbol: 'asc' },
      }),
      db.trade.findMany({
        where: {
          user_id: uid,
          setup: { not: null },
        },
        distinct: ['setup'],
        select: { setup: true },
        orderBy: { setup: 'asc' },
      }),
    ]);
    return {
      symbols: symbolRows.map((r) => r.symbol),
      setups: setupRows.map((r) => r.setup).filter((s) => s && s.trim() !== ''),
    };
  },

  findRecentClosed: async (userId, limit = 40) => {
    const uid = assertUserId(userId);
    const rows = await forUser(uid).trade.findMany({
      where: { user_id: uid, result: { not: 'open' } },
      orderBy: [{ traded_at: 'desc' }, { id: 'desc' }],
      take: Number(limit),
    });
    return rows.map(serializeTrade);
  },

  countFiltered: (filters = {}) => {
    const uid = assertUserId(filters.userId);
    return forUser(uid).trade.count({
      where: buildTradeWhere(filters),
    });
  },

  listSummaries: async (filters = {}, { limit, offset } = {}) => {
    const uid = assertUserId(filters.userId);
    const hasLimit = limit !== undefined && limit !== null;
    const rows = await forUser(uid).trade.findMany({
      where: buildTradeWhere(filters),
      select: {
        id: true,
        exchange: true,
        symbol: true,
        segment: true,
        direction: true,
        timeframe: true,
        traded_at: true,
        sell_at: true,
        entry_price: true,
        exit_price: true,
        stop_loss: true,
        take_profit: true,
        position_size: true,
        invested_amount: true,
        risk_amount: true,
        risk_reward_ratio: true,
        balance_amount: true,
        brokerage: true,
        pnl: true,
        result: true,
        setup: true,
        screenshot_path: true,
        screenshot_paths: true,
        ai_analysis: true,
      },
      orderBy: [{ traded_at: 'desc' }, { id: 'desc' }],
      ...(hasLimit ? { take: Number(limit), skip: Number(offset || 0) } : {}),
    });
    return rows.map(({ ai_analysis, ...rest }) => ({
      ...serializeTrade(rest),
      analyzed: ai_analysis !== null ? 1 : 0,
    }));
  },

  findByIdAndUser: async (id, userId) => {
    const uid = assertUserId(userId);
    const row = await forUser(uid).trade.findFirst({
      where: { id: Number(id), user_id: uid },
    });
    return serializeTrade(row);
  },

  findScreenshotByIdAndUser: (id, userId) => {
    const uid = assertUserId(userId);
    return forUser(uid).trade.findFirst({
      where: { id: Number(id), user_id: uid },
      select: { screenshot_path: true, screenshot_paths: true },
    });
  },

  create: async (userId, data) => {
    const uid = assertUserId(userId);
    const created = await forUser(uid).trade.create({
      data: prepareTradeWriteData({ ...data, user_id: uid }),
      select: { id: true },
    });
    return created.id;
  },

  updateByIdAndUser: async (id, userId, data) => {
    const uid = assertUserId(userId);
    const { user_id: _ignored, ...rest } = data || {};
    const clean = prepareTradeWriteData(rest);
    if (!Object.keys(clean).length) return;
    await forUser(uid).trade.updateMany({
      where: { id: Number(id), user_id: uid },
      data: clean,
    });
  },

  deleteByIdAndUser: async (id, userId) => {
    const uid = assertUserId(userId);
    await forUser(uid).trade.deleteMany({
      where: { id: Number(id), user_id: uid },
    });
  },

  saveAiAnalysis: async (id, userId, analysis) => {
    const uid = assertUserId(userId);
    await forUser(uid).trade.updateMany({
      where: { id: Number(id), user_id: uid },
      data: {
        ai_analysis: analysis,
        ai_analyzed_at: new Date(),
      },
    });
  },
};
