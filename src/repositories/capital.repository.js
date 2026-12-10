import { pool } from '../config/db.js';

export const capitalRepository = {
  findPlanByUserId: async (userId) => {
    const [[row]] = await pool.query(
      'SELECT * FROM capital_plans WHERE user_id = ?',
      [userId]
    );
    return row || null;
  },

  upsertPlan: async ({ userId, initialCapital, riskPercent, riskRewardRatio, maxTrades, currency }) => {
    await pool.query(
      `INSERT INTO capital_plans (user_id, initial_capital, risk_percent, risk_reward_ratio, max_trades, currency)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         initial_capital = VALUES(initial_capital),
         risk_percent = VALUES(risk_percent),
         risk_reward_ratio = VALUES(risk_reward_ratio),
         max_trades = VALUES(max_trades),
         currency = VALUES(currency)`,
      [userId, initialCapital, riskPercent, riskRewardRatio, maxTrades, currency]
    );
  },

  findAllTradesAsc: async (userId) => {
    const [rows] = await pool.query(
      'SELECT * FROM trades WHERE user_id = ? ORDER BY traded_at ASC, id ASC',
      [userId]
    );
    return rows;
  },
};
