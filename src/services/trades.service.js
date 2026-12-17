import { tradesRepository } from '../repositories/trades.repository.js';
import { capitalRepository } from '../repositories/capital.repository.js';
import { aiService } from './ai.service.js';
import { marketService } from './market.service.js';
import { buildDashboardAnalytics, formatSummaryForAI } from '../utils/analytics.js';
import { buildCapitalAnalytics, recalculateUserLedger } from '../utils/capitalAnalytics.js';
import { createError } from '../utils/appError.js';
import { parseScreenshotsList } from '../config/db.js';
import { UPLOAD_DIR, removeUploadedFiles } from '../middleware/upload.middleware.js';

const MAX_TRADE_IMAGES = 3;

function normalizeFileList(filesOrFile) {
  if (!filesOrFile) return [];
  return (Array.isArray(filesOrFile) ? filesOrFile : [filesOrFile]).filter(Boolean).slice(0, MAX_TRADE_IMAGES);
}

function getTradeScreenshots(trade) {
  if (!trade) return [];
  if (Array.isArray(trade.screenshots) && trade.screenshots.length) {
    return trade.screenshots.slice(0, MAX_TRADE_IMAGES);
  }
  return parseScreenshotsList(trade.screenshot_paths, trade.screenshot_path);
}

function parseRetainedScreenshots(raw, allowedScreenshots) {
  if (raw === undefined || raw === null) return null;
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
  }
  const allowedSet = new Set(allowedScreenshots);
  const out = [];
  const seen = new Set();
  for (const name of list) {
    if (typeof name === 'string' && allowedSet.has(name) && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out.slice(0, MAX_TRADE_IMAGES);
}

const FIELDS = [
  'exchange', 'symbol', 'segment', 'direction', 'timeframe', 'traded_at', 'sell_at',
  'entry_price', 'exit_price', 'stop_loss', 'take_profit', 'position_size',
  'invested_amount', 'risk_amount', 'risk_reward_ratio', 'balance_amount',
  'brokerage', 'pnl', 'setup', 'reason', 'outcome_notes', 'emotions',
];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pendingAiTrades = new Set();

async function autoFillAndSaveTradeFromScreenshot({ tradeId, userId }) {
  const current = await tradesRepository.findByIdAndUser(tradeId, userId);
  const screenshots = getTradeScreenshots(current);
  if (!screenshots.length) return current;

  const [rawPlan, allTrades] = await Promise.all([
    capitalRepository.findPlanByUserId(userId),
    capitalRepository.findAllTradesAsc(userId),
  ]);
  const cap = buildCapitalAnalytics({ plan: rawPlan, trades: allTrades });
  const plan = cap.plan;

  const rawExtracted = await aiService.extractTradeFromScreenshot(UPLOAD_DIR, screenshots, plan);
  const extracted = normalizeExtractedFields(rawExtracted);

  const merged = {
    exchange: current.exchange || 'NSE',
    symbol: current.symbol === 'PENDING' ? '' : current.symbol,
    segment: current.segment,
    direction: current.direction,
    timeframe: current.timeframe,
    traded_at: current.traded_at,
    entry_price: current.entry_price,
    exit_price: current.exit_price,
    stop_loss: current.stop_loss,
    take_profit: current.take_profit,
    position_size: current.position_size,
    invested_amount: current.invested_amount,
    risk_amount: current.risk_amount,
    risk_reward_ratio: current.risk_reward_ratio,
    brokerage: current.brokerage,
    balance_amount: current.balance_amount,
    pnl: current.pnl,
    setup: current.setup,
    emotions: current.emotions,
    reason: current.reason,
    outcome_notes: current.outcome_notes,
  };

  const filled = mergeMissingFields(merged, extracted);
  filled.status = current.result === 'open' ? 'open' : 'closed';

  // Derive remaining sizing/risk/journal fields strictly from the user's manual Entry, Exit, SL, Target, and Quantity
  const entry = filled.entry_price !== null && filled.entry_price !== undefined && filled.entry_price !== '' ? Number(filled.entry_price) : null;
  const sl = filled.stop_loss !== null && filled.stop_loss !== undefined && filled.stop_loss !== '' ? Number(filled.stop_loss) : null;
  const qty = filled.position_size !== null && filled.position_size !== undefined && filled.position_size !== '' ? Number(filled.position_size) : null;
  if (entry && entry > 0) {
    const riskPerShare = sl && sl > 0 ? Math.abs(entry - sl) : 0;
    if (!filled.invested_amount && qty) {
      filled.invested_amount = round2(entry * qty);
    }
    if (!filled.risk_amount && qty && riskPerShare > 0) {
      filled.risk_amount = round2(riskPerShare * qty);
    }
    if (!filled.risk_reward_ratio && filled.take_profit && riskPerShare > 0) {
      filled.risk_reward_ratio = `1:${round2(Math.abs(Number(filled.take_profit) - entry) / riskPerShare)}`;
    }
    if ((filled.brokerage === null || filled.brokerage === undefined || filled.brokerage === '') && filled.invested_amount) {
      filled.brokerage = round2(Number(filled.invested_amount) * 0.001);
    }
  }

  if (!filled.timeframe) filled.timeframe = '1D';
  if (!filled.setup) filled.setup = 'Chart Setup';
  if (!filled.emotions) filled.emotions = 'Objective / Disciplined';
  if (!filled.outcome_notes) {
    filled.outcome_notes =
      filled.status === 'open'
        ? 'Position active — monitoring entry, stop loss, and target levels.'
        : 'Closed based on price action relative to planned stop loss and target.';
  }

  const patch = cleanTradeInput(filled);
  if (!patch.symbol) patch.symbol = current.symbol;
  if (Object.keys(patch).length) {
    await tradesRepository.updateByIdAndUser(tradeId, userId, patch);
  }

  await tradesService.recalculateAllTrades(userId);
  return tradesRepository.findByIdAndUser(tradeId, userId);
}

function scheduleBackgroundAi({ tradeId, userId, autoFill, runAi }) {
  if (!autoFill && !runAi) return false;
  pendingAiTrades.add(tradeId);
  setImmediate(async () => {
    try {
      if (autoFill) {
        try {
          await autoFillAndSaveTradeFromScreenshot({ tradeId, userId });
        } catch (err) {
          console.error(`Background AI auto-fill failed for trade ${tradeId}:`, err.message);
        }
      }

      if (runAi) {
        try {
          const latest = await tradesRepository.findByIdAndUser(tradeId, userId);
          if (latest) {
            const analysis = await aiService.analyzeTrade(latest, UPLOAD_DIR);
            await tradesRepository.saveAiAnalysis(tradeId, userId, analysis);
          }
        } catch (err) {
          console.error(`Background AI analysis failed for trade ${tradeId}:`, err.message);
        }
      }
    } finally {
      pendingAiTrades.delete(tradeId);
    }
  });
  return true;
}

function deriveComputedFields(d, explicitStatus = null) {
  const entry = d.entry_price !== null && d.entry_price !== undefined ? Number(d.entry_price) : null;
  const exit = d.exit_price !== null && d.exit_price !== undefined ? Number(d.exit_price) : null;
  const sl = d.stop_loss !== null && d.stop_loss !== undefined ? Number(d.stop_loss) : null;
  const tp = d.take_profit !== null && d.take_profit !== undefined ? Number(d.take_profit) : null;
  const qty = d.position_size !== null && d.position_size !== undefined ? Number(d.position_size) : null;

  if ((d.invested_amount === null || d.invested_amount === undefined) && entry !== null && qty !== null) {
    d.invested_amount = round2(entry * qty);
  }
  if ((d.risk_amount === null || d.risk_amount === undefined) && entry !== null && sl !== null && qty !== null) {
    d.risk_amount = round2(Math.abs(entry - sl) * qty);
  }
  if (!d.risk_reward_ratio && entry !== null && sl !== null && tp !== null && Math.abs(entry - sl) > 0) {
    d.risk_reward_ratio = `1:${round2(Math.abs(tp - entry) / Math.abs(entry - sl))}`;
  }

  if (explicitStatus === 'open') {
    d.pnl = null;
    d.result = 'open';
    return d;
  }

  if ((d.pnl === null || d.pnl === undefined) && entry !== null && exit !== null && qty !== null && d.direction) {
    const diff = d.direction === 'short' ? entry - exit : exit - entry;
    d.pnl = round2(diff * qty);
  }

  if (explicitStatus === 'closed') {
    if (d.pnl === null || d.pnl === undefined) d.pnl = 0;
    const p = Number(d.pnl);
    d.result = p > 0 ? 'win' : p < 0 ? 'loss' : 'breakeven';
  } else if (d.pnl !== null && d.pnl !== undefined) {
    const p = Number(d.pnl);
    d.result = p > 0 ? 'win' : p < 0 ? 'loss' : 'breakeven';
  }
  return d;
}

function cleanTradeInput(body = {}) {
  const normalized = { ...body };
  if (normalized.quantity !== undefined && normalized.position_size === undefined) {
    normalized.position_size = normalized.quantity;
  }
  const explicitStatus =
    normalized.status === 'open' ? 'open' : normalized.status === 'closed' ? 'closed' : null;

  const d = {};
  for (const f of FIELDS) {
    const v = normalized[f];
    if (v !== undefined) d[f] = v === '' ? null : v;
  }
  if (d.exchange) d.exchange = String(d.exchange).trim().toUpperCase();
  if (d.symbol) d.symbol = String(d.symbol).trim().toUpperCase();
  if (d.traded_at) {
    const raw = String(d.traded_at);
    d.traded_at = raw.replace('T', ' ') + (raw.length === 16 ? ':00' : '');
  }
  if (d.sell_at) {
    const raw = String(d.sell_at);
    d.sell_at = raw.replace('T', ' ') + (raw.length === 16 ? ':00' : '');
  }
  if ('pnl' in d) {
    const p = Number(d.pnl);
    d.result = d.pnl === null ? 'open' : p > 0 ? 'win' : p < 0 ? 'loss' : 'breakeven';
  }
  return deriveComputedFields(d, explicitStatus);
}

function normalizeExtractedFields(raw = {}) {
  const out = {};
  const setIfPresent = (k, val) => {
    if (val !== null && val !== undefined && val !== '') out[k] = val;
  };
  setIfPresent('exchange', raw.exchange ? String(raw.exchange).toUpperCase() : null);
  setIfPresent('symbol', raw.symbol ? String(raw.symbol).trim().toUpperCase() : null);
  setIfPresent('segment', raw.segment);
  if (raw.direction === 'long' || raw.direction === 'short') out.direction = raw.direction;
  setIfPresent('timeframe', raw.timeframe);
  if (raw.traded_at) setIfPresent('traded_at', String(raw.traded_at).slice(0, 16).replace(' ', 'T'));
  // Entry Price, Exit Price, Stop Loss, Target Price, and Quantity are manual-only mandatory fields.
  for (const numKey of ['invested_amount', 'risk_amount', 'brokerage', 'pnl']) {
    if (raw[numKey] !== null && raw[numKey] !== undefined && Number.isFinite(Number(raw[numKey]))) {
      out[numKey] = Number(raw[numKey]);
    }
  }
  setIfPresent('risk_reward_ratio', raw.risk_reward_ratio);
  setIfPresent('setup', raw.setup);
  setIfPresent('emotions', raw.emotions);
  setIfPresent('reason', raw.reason);
  setIfPresent('outcome_notes', raw.outcome_notes);
  return out;
}

function validateMandatoryManualFields(d, status) {
  const isPositive = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0;
  if (!isPositive(d.entry_price)) {
    throw createError('Entry Price is mandatory and must be greater than 0.', 400);
  }
  if (!isPositive(d.position_size)) {
    throw createError('Quantity is mandatory and must be greater than 0.', 400);
  }
  if ((status === 'closed' || (d.result && d.result !== 'open')) && !isPositive(d.exit_price)) {
    throw createError('Exit Price is mandatory for closed trades and must be greater than 0.', 400);
  }
}

function mergeMissingFields(body = {}, extracted = {}) {
  const merged = { ...body };
  for (const [k, val] of Object.entries(extracted)) {
    const cur = merged[k];
    if (cur === undefined || cur === null || String(cur).trim() === '') {
      merged[k] = val;
    }
  }
  return merged;
}

function withSoftTimeout(promise, ms) {
  return Promise.race([
    promise.catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

async function loadChatContext(userId, body) {
  const { messages, range, from, to, symbol, setup, exchange, search, notes, marketStatus } = body || {};
  if (!Array.isArray(messages) || !messages.some((m) => m?.role === 'user' && String(m.content || '').trim())) {
    throw createError('Please enter a message.', 400);
  }
  const hasFilter = Boolean(
    (range && range !== 'all') || from || to || symbol || setup || exchange || search
  );
  const [filteredRows, plan, allAsc, livePnl] = await Promise.all([
    tradesRepository.findFilteredForDashboard({ userId, range, from, to, symbol, setup, exchange, search }),
    capitalRepository.findPlanByUserId(userId),
    capitalRepository.findAllTradesAsc(userId),
    withSoftTimeout(marketService.getLivePortfolioPnl(userId, { search }), 2500),
  ]);

  const analytics = buildDashboardAnalytics(filteredRows);
  const summaryText = formatSummaryForAI(analytics);
  const overallAllTimeText = hasFilter
    ? formatSummaryForAI(buildDashboardAnalytics(allAsc))
    : null;
  const capital = buildCapitalAnalytics({ plan, trades: allAsc });
  const recentTrades = [...(hasFilter ? filteredRows : allAsc)].reverse().slice(0, 20);

  return {
    messages,
    summaryText,
    overallAllTimeText,
    trades: recentTrades,
    capital,
    livePnl,
    notes: notes || null,
    marketStatus: marketStatus || null,
  };
}

export const tradesService = {
  recalculateAllTrades: async (userId) => {
    const [plan, allAsc] = await Promise.all([
      capitalRepository.findPlanByUserId(userId),
      capitalRepository.findAllTradesAsc(userId),
    ]);
    const { patches } = recalculateUserLedger({ plan, trades: allAsc });
    if (patches.length) {
      await Promise.all(
        patches.map((p) => tradesRepository.updateByIdAndUser(p.id, userId, p.data))
      );
    }
    return { total: allAsc.length, updated: patches.length };
  },

  getStats: (userId, query = {}) => tradesRepository.getStats(userId, { search: query.search }),

  getDashboard: async (userId, query = {}) => {
    const filtersObj = { userId, ...query };
    const [rows, filters] = await Promise.all([
      tradesRepository.findFilteredForDashboard(filtersObj),
      tradesRepository.findDistinctFilters(userId),
    ]);
    return {
      ...buildDashboardAnalytics(rows),
      filters,
    };
  },

  chatWithCoach: async (userId, body) => {
    const ctx = await loadChatContext(userId, body);
    const reply = await aiService.chatWithCoach(ctx);
    return { reply };
  },

  chatWithCoachStream: async (userId, body, { onDelta, signal } = {}) => {
    const ctx = await loadChatContext(userId, body);
    const reply = await aiService.chatWithCoachStream({ ...ctx, onDelta, signal });
    return { reply };
  },

  getInsights: async (userId) => {
    const rows = await tradesRepository.findRecentClosed(userId, 40);
    if (rows.length < 3) {
      throw createError('Log at least 3 closed trades first.', 400);
    }
    const insights = await aiService.reviewTrades(rows);
    return { insights };
  },

  extractFromScreenshot: async (filesOrFile) => {
    const files = normalizeFileList(filesOrFile);
    if (!files.length) throw createError('Please attach a chart or order screenshot.', 400);
    const filenames = files.map((f) => f.filename);
    try {
      const raw = await aiService.extractTradeFromScreenshot(UPLOAD_DIR, filenames);
      return normalizeExtractedFields(raw);
    } finally {
      await removeUploadedFiles(filenames);
    }
  },

  listTrades: async (userId, { result, symbol, exchange, search, page, limit } = {}) => {
    const [plan, allAsc] = await Promise.all([
      capitalRepository.findPlanByUserId(userId),
      capitalRepository.findAllTradesAsc(userId),
    ]);
    const cap = buildCapitalAnalytics({ plan, trades: allAsc });
    const byId = new Map(cap.ledger.map((item) => [item.id, item]));

    const listFilters = { userId, result, symbol, exchange, search };
    const paginate = page !== undefined || limit !== undefined;

    if (paginate) {
      const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 10));
      const total = await tradesRepository.countFiltered(listFilters);
      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const requestedPage = Math.max(1, Number.parseInt(page, 10) || 1);
      const safePage = Math.min(requestedPage, totalPages);
      const offset = (safePage - 1) * safeLimit;
      const rows = await tradesRepository.listSummaries(listFilters, {
        limit: safeLimit,
        offset,
      });
      const items = rows.map((r) => {
        const enriched = byId.get(r.id);
        return {
          ...(enriched ? { ...r, ...enriched } : r),
          ai_processing: pendingAiTrades.has(r.id),
        };
      });
      return { items, total, page: safePage, limit: safeLimit, totalPages };
    }

    const rows = await tradesRepository.listSummaries(listFilters);
    return rows.map((r) => {
      const enriched = byId.get(r.id);
      return {
        ...(enriched ? { ...r, ...enriched } : r),
        ai_processing: pendingAiTrades.has(r.id),
      };
    });
  },

  getTradeById: async (userId, id) => {
    const row = await tradesRepository.findByIdAndUser(id, userId);
    if (!row) throw createError('Trade not found', 404);
    const [plan, allAsc] = await Promise.all([
      capitalRepository.findPlanByUserId(userId),
      capitalRepository.findAllTradesAsc(userId),
    ]);
    const cap = buildCapitalAnalytics({ plan, trades: allAsc });
    const enriched = cap.ledger.find((item) => item.id === row.id);
    return {
      ...row,
      invested_amount: row.invested_amount ?? enriched?.invested_amount ?? null,
      risk_amount: row.risk_amount ?? enriched?.risk_amount ?? null,
      risk_reward_ratio: row.risk_reward_ratio ?? enriched?.risk_reward_ratio ?? null,
      balance_amount: row.balance_amount ?? enriched?.balance_amount ?? null,
      ai_processing: pendingAiTrades.has(row.id),
    };
  },

  createTrade: async (userId, body, filesOrFile) => {
    const files = normalizeFileList(filesOrFile);
    const uploadedNames = files.map((f) => f.filename);
    const autoFill = Boolean(uploadedNames.length && (body.auto_fill === 'true' || body.auto_fill === true || !body.symbol));
    const runAi = body.run_ai === 'true' || body.run_ai === true;

    const d = cleanTradeInput(body);
    if (!d.exchange) d.exchange = 'NSE';
    if (!d.direction) d.direction = 'long';
    if (!d.symbol && autoFill) d.symbol = 'PENDING';
    if (!d.symbol || !d.direction || !d.traded_at) {
      await removeUploadedFiles(uploadedNames);
      throw createError('Symbol, direction and date are required.', 400);
    }
    if (!d.result) d.result = 'open';
    try {
      validateMandatoryManualFields(d, body.status);
    } catch (err) {
      await removeUploadedFiles(uploadedNames);
      throw err;
    }
    d.initial_stop_loss = d.stop_loss;
    d.screenshot_path = uploadedNames[0] ?? null;
    d.screenshot_paths = uploadedNames.length ? JSON.stringify(uploadedNames) : null;

    const id = await tradesRepository.create(userId, d);
    await tradesService.recalculateAllTrades(userId);
    const ai_pending = scheduleBackgroundAi({ tradeId: id, userId, autoFill, runAi });
    return { id, ai_pending };
  },

  updateTrade: async (userId, id, body, filesOrFile) => {
    const files = normalizeFileList(filesOrFile);
    const uploadedNames = files.map((f) => f.filename);
    const existing = await tradesRepository.findByIdAndUser(id, userId);
    if (!existing) {
      await removeUploadedFiles(uploadedNames);
      throw createError('Trade not found', 404);
    }

    const existingList = getTradeScreenshots(existing);
    const retained = parseRetainedScreenshots(body.existing_screenshots, existingList);
    const nextScreenshots =
      retained !== null
        ? [...retained, ...uploadedNames].slice(0, MAX_TRADE_IMAGES)
        : uploadedNames.length
        ? uploadedNames.slice(0, MAX_TRADE_IMAGES)
        : existingList;

    const hasScreenshot = nextScreenshots.length > 0;
    const autoFill = Boolean(hasScreenshot && (body.auto_fill === 'true' || body.auto_fill === true));
    const runAi = body.run_ai === 'true' || body.run_ai === true;

    const d = cleanTradeInput(body);
    try {
      validateMandatoryManualFields(d, body.status);
    } catch (err) {
      await removeUploadedFiles(uploadedNames);
      throw err;
    }

    // Recalculate auto-derived sizing/risk/balance if Entry, Qty, SL, Target, Exit or Direction changed
    // and the caller sent back unchanged stored values rather than an explicit override.
    const sameNum = (a, b) =>
      (a == null && b == null) ||
      (a != null && b != null && Math.abs(Number(a) - Number(b)) < 1e-6);
    const effEntry = d.entry_price !== undefined ? d.entry_price : existing.entry_price;
    const effExit = d.exit_price !== undefined ? d.exit_price : existing.exit_price;
    const effSl = d.stop_loss !== undefined ? d.stop_loss : existing.stop_loss;
    const effTp = d.take_profit !== undefined ? d.take_profit : existing.take_profit;
    const effQty = d.position_size !== undefined ? d.position_size : existing.position_size;
    const effDir = d.direction !== undefined ? d.direction : existing.direction;

    const entryOrQtyChanged =
      !sameNum(effEntry, existing.entry_price) || !sameNum(effQty, existing.position_size);
    const slChanged = !sameNum(effSl, existing.stop_loss);
    const tpChanged = !sameNum(effTp, existing.take_profit);
    const exitOrDirChanged =
      !sameNum(effExit, existing.exit_price) || effDir !== existing.direction;

    if (entryOrQtyChanged && (d.invested_amount === undefined || sameNum(d.invested_amount, existing.invested_amount))) {
      if (effEntry != null && effQty != null) {
        d.invested_amount = round2(Number(effEntry) * Number(effQty));
      }
      if (d.balance_amount === undefined || sameNum(d.balance_amount, existing.balance_amount)) {
        d.balance_amount = null;
      }
    }
    if ((entryOrQtyChanged || slChanged) && (d.risk_amount === undefined || sameNum(d.risk_amount, existing.risk_amount))) {
      if (effEntry != null && effSl != null && effQty != null) {
        d.risk_amount = round2(Math.abs(Number(effEntry) - Number(effSl)) * Number(effQty));
      }
    }
    if (
      (d.entry_price !== undefined && !sameNum(effEntry, existing.entry_price) || slChanged || tpChanged) &&
      (d.risk_reward_ratio === undefined || d.risk_reward_ratio === existing.risk_reward_ratio)
    ) {
      if (effEntry != null && effSl != null && effTp != null && Math.abs(Number(effEntry) - Number(effSl)) > 0) {
        d.risk_reward_ratio = `1:${round2(Math.abs(Number(effTp) - Number(effEntry)) / Math.abs(Number(effEntry) - Number(effSl)))}`;
      }
    }
    if (
      (entryOrQtyChanged || exitOrDirChanged) &&
      d.result !== 'open' &&
      (body.status === 'closed' || existing.result !== 'open') &&
      (d.pnl === undefined || sameNum(d.pnl, existing.pnl))
    ) {
      if (effEntry != null && effExit != null && effQty != null && effDir) {
        const diff = effDir === 'short' ? Number(effEntry) - Number(effExit) : Number(effExit) - Number(effEntry);
        d.pnl = round2(diff * Number(effQty));
        d.result = d.pnl > 0 ? 'win' : d.pnl < 0 ? 'loss' : 'breakeven';
        if (d.balance_amount === undefined || sameNum(d.balance_amount, existing.balance_amount)) {
          d.balance_amount = null;
        }
      }
    }

    const screenshotsChanged = retained !== null || uploadedNames.length > 0;
    if (screenshotsChanged) {
      d.screenshot_path = nextScreenshots[0] ?? null;
      d.screenshot_paths = nextScreenshots.length ? JSON.stringify(nextScreenshots) : null;
    }
    if (Object.keys(d).length) {
      await tradesRepository.updateByIdAndUser(id, userId, d);
    }
    if (screenshotsChanged) {
      const keepSet = new Set(nextScreenshots);
      const removedOld = existingList.filter((name) => !keepSet.has(name));
      const excessUploads = uploadedNames.filter((name) => !keepSet.has(name));
      await removeUploadedFiles([...removedOld, ...excessUploads]);
    }
    await tradesService.recalculateAllTrades(userId);

    const tradeId = Number(id);
    const ai_pending = scheduleBackgroundAi({ tradeId, userId, autoFill, runAi });
    return { id: tradeId, ai_pending };
  },

  deleteTrade: async (userId, id) => {
    const existing = await tradesRepository.findScreenshotByIdAndUser(id, userId);
    if (!existing) throw createError('Trade not found', 404);
    const allFiles = getTradeScreenshots(existing);
    await tradesRepository.deleteByIdAndUser(id, userId);
    await removeUploadedFiles(allFiles);
    await tradesService.recalculateAllTrades(userId);
  },

  analyzeTrade: async (userId, id) => {
    let trade = await tradesRepository.findByIdAndUser(id, userId);
    if (!trade) throw createError('Trade not found', 404);
    if (getTradeScreenshots(trade).length && (!trade.entry_price || !trade.reason || !trade.setup || !trade.timeframe)) {
      try {
        trade = await autoFillAndSaveTradeFromScreenshot({ tradeId: trade.id, userId });
      } catch (err) {
        console.warn(`Pre-analysis auto-fill skipped for trade ${trade.id}:`, err.message);
      }
    }
    const analysis = await aiService.analyzeTrade(trade, UPLOAD_DIR);
    await tradesRepository.saveAiAnalysis(trade.id, userId, analysis);
    const updated = await tradesService.getTradeById(userId, trade.id);
    return { ai_analysis: analysis, trade: updated };
  },

  trailStopLoss: async (userId, id, { stop_loss, note } = {}) => {
    const trade = await tradesRepository.findByIdAndUser(id, userId);
    if (!trade) throw createError('Trade not found', 404);
    if (trade.result !== 'open') {
      throw createError('Trailing stop loss can only be updated on open trades.', 400);
    }
    const newSl = Number(stop_loss);
    if (!Number.isFinite(newSl) || newSl <= 0) {
      throw createError('Trailing Stop Loss must be greater than 0.', 400);
    }

    let history = [];
    if (trade.trailing_sl_history) {
      try {
        const parsed = JSON.parse(trade.trailing_sl_history);
        if (Array.isArray(parsed)) history = parsed;
      } catch {
        history = [];
      }
    }

    const istNow = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' });
    history.push({
      from: trade.stop_loss !== null && trade.stop_loss !== undefined ? Number(trade.stop_loss) : null,
      to: newSl,
      note: note ? String(note).trim() : null,
      updated_at: istNow,
    });

    const entry = trade.entry_price !== null ? Number(trade.entry_price) : null;
    const qty = trade.position_size !== null ? Number(trade.position_size) : null;
    let nextRisk = trade.risk_amount;
    if (entry && qty) {
      const inProfit = trade.direction === 'short' ? newSl <= entry : newSl >= entry;
      nextRisk = inProfit ? 0 : round2(Math.abs(entry - newSl) * qty);
    }

    await tradesRepository.updateByIdAndUser(trade.id, userId, {
      initial_stop_loss: trade.initial_stop_loss ?? trade.stop_loss,
      stop_loss: newSl,
      risk_amount: nextRisk,
      trailing_sl_history: JSON.stringify(history),
    });
    await tradesService.recalculateAllTrades(userId);

    return tradesService.getTradeById(userId, trade.id);
  },

  closeTrade: async (userId, id, { exit_price, sell_at, brokerage, pnl, outcome_notes } = {}) => {
    const trade = await tradesRepository.findByIdAndUser(id, userId);
    if (!trade) throw createError('Trade not found', 404);

    const exit = Number(exit_price);
    if (!Number.isFinite(exit) || exit <= 0) {
      throw createError('Exit Price is mandatory to close a trade and must be greater than 0.', 400);
    }

    const entry = Number(trade.entry_price);
    const qty = Number(trade.position_size);
    let finalPnl = pnl !== undefined && pnl !== '' && pnl !== null ? Number(pnl) : null;
    if (finalPnl === null && Number.isFinite(entry) && Number.isFinite(qty)) {
      const diff = trade.direction === 'short' ? entry - exit : exit - entry;
      finalPnl = round2(diff * qty);
    }
    if (finalPnl === null || !Number.isFinite(finalPnl)) finalPnl = 0;
    finalPnl = round2(finalPnl);

    const result = finalPnl > 0 ? 'win' : finalPnl < 0 ? 'loss' : 'breakeven';
    const patch = {
      exit_price: exit,
      pnl: finalPnl,
      result,
    };
    if (sell_at !== undefined && sell_at !== null && String(sell_at).trim() !== '') {
      const raw = String(sell_at).trim();
      patch.sell_at = raw.replace('T', ' ') + (raw.length === 16 ? ':00' : '');
    }
    if (brokerage !== undefined && brokerage !== '' && brokerage !== null && Number.isFinite(Number(brokerage))) {
      patch.brokerage = round2(Number(brokerage));
    }
    if (outcome_notes !== undefined && String(outcome_notes).trim() !== '') {
      patch.outcome_notes = String(outcome_notes).trim();
    }

    await tradesRepository.updateByIdAndUser(trade.id, userId, patch);
    await tradesService.recalculateAllTrades(userId);

    return tradesService.getTradeById(userId, trade.id);
  },
};
