import { assertUserId, forUser, serializeCapitalPlan, serializeTrade } from '../config/db.js';

export const capitalRepository = {
  findPlanByUserId: async (userId) => {
    const uid = assertUserId(userId);
    const row = await forUser(uid).capitalPlan.findUnique({
      where: { user_id: uid },
    });
    return serializeCapitalPlan(row);
  },

  upsertPlan: async ({ userId, initialCapital, riskPercent, riskRewardRatio, maxTrades, currency }) => {
    const uid = assertUserId(userId);
    await forUser(uid).capitalPlan.upsert({
      where: { user_id: uid },
      create: {
        user_id: uid,
        initial_capital: initialCapital,
        risk_percent: riskPercent,
        risk_reward_ratio: riskRewardRatio,
        max_trades: maxTrades,
        currency,
      },
      update: {
        initial_capital: initialCapital,
        risk_percent: riskPercent,
        risk_reward_ratio: riskRewardRatio,
        max_trades: maxTrades,
        currency,
      },
    });
  },

  findAllTradesAsc: async (userId) => {
    const uid = assertUserId(userId);
    const rows = await forUser(uid).trade.findMany({
      where: { user_id: uid },
      orderBy: [{ traded_at: 'asc' }, { id: 'asc' }],
    });
    return rows.map(serializeTrade);
  },

  findCapitalTradesAsc: async (userId) => {
    const uid = assertUserId(userId);
    const rows = await forUser(uid).trade.findMany({
      where: { user_id: uid },
      select: {
        id: true,
        exchange: true,
        symbol: true,
        direction: true,
        traded_at: true,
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
      },
      orderBy: [{ traded_at: 'asc' }, { id: 'asc' }],
    });
    return rows.map(serializeTrade);
  },
};
