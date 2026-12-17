import { capitalRepository } from '../repositories/capital.repository.js';
import { tradesRepository } from '../repositories/trades.repository.js';
import { buildCapitalAnalytics, recalculateUserLedger } from '../utils/capitalAnalytics.js';
import { createError } from '../utils/appError.js';

export const capitalService = {
  getCapitalOverview: async (userId) => {
    const [plan, trades] = await Promise.all([
      capitalRepository.findPlanByUserId(userId),
      capitalRepository.findCapitalTradesAsc(userId),
    ]);
    return buildCapitalAnalytics({ plan, trades });
  },

  savePlan: async (userId, body = {}) => {
    const initialCapital = Number(body.initial_capital);
    const riskPercent = Number(body.risk_percent);
    const riskRewardRatio = Number(body.risk_reward_ratio);
    const maxTrades = Math.round(Number(body.max_trades));
    const currency = String(body.currency || '₹').slice(0, 12);

    if (!Number.isFinite(initialCapital) || initialCapital <= 0) {
      throw createError('Initial capital must be a positive amount.', 400);
    }
    if (!Number.isFinite(riskPercent) || riskPercent <= 0 || riskPercent > 100) {
      throw createError('Risk % per trade must be between 0.01 and 100.', 400);
    }
    if (!Number.isFinite(riskRewardRatio) || riskRewardRatio <= 0) {
      throw createError('Reward ratio must be greater than 0 (e.g. 2 for 1:2).', 400);
    }
    if (!Number.isInteger(maxTrades) || maxTrades < 1 || maxTrades > 100) {
      throw createError('Max concurrent trades must be between 1 and 100.', 400);
    }

    await capitalRepository.upsertPlan({
      userId,
      initialCapital: Math.round(initialCapital * 100) / 100,
      riskPercent: Math.round(riskPercent * 100) / 100,
      riskRewardRatio: Math.round(riskRewardRatio * 100) / 100,
      maxTrades,
      currency,
    });

    const [updatedPlan, allAsc] = await Promise.all([
      capitalRepository.findPlanByUserId(userId),
      capitalRepository.findAllTradesAsc(userId),
    ]);
    const { patches } = recalculateUserLedger({ plan: updatedPlan, trades: allAsc });
    if (patches.length) {
      await Promise.all(
        patches.map((p) => tradesRepository.updateByIdAndUser(p.id, userId, p.data))
      );
    }

    return capitalService.getCapitalOverview(userId);
  },
};
