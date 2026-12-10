import { tradesService } from '../services/trades.service.js';
import { marketService } from '../services/market.service.js';

export const tradesController = {
  stats: async (req, res, next) => {
    try {
      res.json(await tradesService.getStats(req.user.id));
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

  insights: async (req, res, next) => {
    try {
      res.json(await tradesService.getInsights(req.user.id));
    } catch (e) {
      next(e);
    }
  },

  extract: async (req, res, next) => {
    try {
      res.json(await tradesService.extractFromScreenshot(req.file));
    } catch (e) {
      next(e);
    }
  },

  livePnl: async (req, res, next) => {
    try {
      const includeAiSummary = req.query.ai === 'true';
      const force = req.query.force === 'true';
      res.json(await marketService.getLivePortfolioPnl(req.user.id, { includeAiSummary, force }));
    } catch (e) {
      next(e);
    }
  },

  livePnlAi: async (req, res, next) => {
    try {
      res.json(
        await marketService.getLivePortfolioPnl(req.user.id, {
          includeAiSummary: true,
          force: true,
        })
      );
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
      const created = await tradesService.createTrade(req.user.id, req.body, req.file);
      res.status(201).json(created);
    } catch (e) {
      next(e);
    }
  },

  update: async (req, res, next) => {
    try {
      res.json(await tradesService.updateTrade(req.user.id, req.params.id, req.body, req.file));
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
