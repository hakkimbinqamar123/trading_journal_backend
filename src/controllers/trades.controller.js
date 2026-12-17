import { tradesService } from '../services/trades.service.js';
import { marketService } from '../services/market.service.js';

function getUploadedFiles(req) {
  const fromMulti = Array.isArray(req.files?.screenshots) ? req.files.screenshots : [];
  const fromLegacyField = Array.isArray(req.files?.screenshot) ? req.files.screenshot : [];
  const fromSingle = req.file ? [req.file] : [];
  return [...fromMulti, ...fromLegacyField, ...fromSingle].slice(0, 3);
}

export const tradesController = {
  stats: async (req, res, next) => {
    try {
      res.json(await tradesService.getStats(req.user.id, req.query));
    } catch (e) {
      next(e);
    }
  },

  dashboard: async (req, res, next) => {
    try {
      res.json(await tradesService.getDashboard(req.user.id, req.query));
    } catch (e) {
      next(e);
    }
  },

  chat: async (req, res, next) => {
    try {
      res.json(await tradesService.chatWithCoach(req.user.id, req.body));
    } catch (e) {
      next(e);
    }
  },

  chatStream: async (req, res, next) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const { reply } = await tradesService.chatWithCoachStream(req.user.id, req.body, {
        signal: controller.signal,
        onDelta: (delta) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ delta })}\n\n`);
          }
        },
      });
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ done: true, reply })}\n\n`);
        res.end();
      }
    } catch (e) {
      if (e?.name === 'AbortError') return;
      if (!res.headersSent) return next(e);
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ error: e.message || 'Chat failed' })}\n\n`);
        res.end();
      }
    }
  },

  insights: async (req, res, next) => {
    try {
      res.json(await tradesService.getInsights(req.user.id));
    } catch (e) {
      next(e);
    }
  },

  extract: async (req, res, next) => {
    try {
      res.json(await tradesService.extractFromScreenshot(getUploadedFiles(req)));
    } catch (e) {
      next(e);
    }
  },

  livePnl: async (req, res, next) => {
    try {
      const includeAiSummary = req.query.ai === 'true';
      const force = req.query.force === 'true';
      const { range, from, to, symbol, setup, exchange, search = '' } = req.query;
      res.json(
        await marketService.getLivePortfolioPnl(req.user.id, {
          includeAiSummary,
          force,
          range,
          from,
          to,
          symbol,
          setup,
          exchange,
          search,
        })
      );
    } catch (e) {
      next(e);
    }
  },

  livePnlAi: async (req, res, next) => {
    try {
      const { range, from, to, symbol, setup, exchange, search = '' } = req.query;
      res.json(
        await marketService.getLivePortfolioPnl(req.user.id, {
          includeAiSummary: true,
          force: true,
          range,
          from,
          to,
          symbol,
          setup,
          exchange,
          search,
        })
      );
    } catch (e) {
      next(e);
    }
  },

  recalculateAll: async (req, res, next) => {
    try {
      const summary = await tradesService.recalculateAllTrades(req.user.id);
      const livePnl = await Promise.race([
        marketService.getLivePortfolioPnl(req.user.id, { force: true }).catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 3500)),
      ]);
      res.json({ ...summary, livePnl });
    } catch (e) {
      next(e);
    }
  },

  list: async (req, res, next) => {
    try {
      res.json(await tradesService.listTrades(req.user.id, req.query));
    } catch (e) {
      next(e);
    }
  },

  getById: async (req, res, next) => {
    try {
      res.json(await tradesService.getTradeById(req.user.id, req.params.id));
    } catch (e) {
      next(e);
    }
  },

  create: async (req, res, next) => {
    try {
      const created = await tradesService.createTrade(req.user.id, req.body, getUploadedFiles(req));
      res.status(201).json(created);
    } catch (e) {
      next(e);
    }
  },

  update: async (req, res, next) => {
    try {
      res.json(await tradesService.updateTrade(req.user.id, req.params.id, req.body, getUploadedFiles(req)));
    } catch (e) {
      next(e);
    }
  },

  remove: async (req, res, next) => {
    try {
      await tradesService.deleteTrade(req.user.id, req.params.id);
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  },

  analyze: async (req, res, next) => {
    try {
      res.json(await tradesService.analyzeTrade(req.user.id, req.params.id));
    } catch (e) {
      next(e);
    }
  },

  trailStopLoss: async (req, res, next) => {
    try {
      res.json(await tradesService.trailStopLoss(req.user.id, req.params.id, req.body));
    } catch (e) {
      next(e);
    }
  },

  closeTrade: async (req, res, next) => {
    try {
      res.json(await tradesService.closeTrade(req.user.id, req.params.id, req.body));
    } catch (e) {
      next(e);
    }
  },
};
