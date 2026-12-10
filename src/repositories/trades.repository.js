import { pool } from '../config/db.js';

export const tradesRepository = {
  getStats: async (userId) => {
    const [[overall]] = await pool.query(
      `SELECT COUNT(*) AS total, SUM(result='win') AS wins, SUM(result='loss') AS losses,
              COALESCE(SUM(pnl),0) AS total_pnl,
              AVG(CASE WHEN result='win' THEN pnl END) AS avg_win,
              AVG(CASE WHEN result='loss' THEN pnl END) AS avg_loss
       FROM trades WHERE user_id = ? AND result <> 'open'`,
      [userId]
    );
    const [bySetup] = await pool.query(
      `SELECT COALESCE(setup,'(none)') AS setup, COUNT(*) AS total,
              SUM(result='win') AS wins, COALESCE(SUM(pnl),0) AS total_pnl
       FROM trades WHERE user_id = ? AND result <> 'open' GROUP BY setup ORDER BY total_pnl DESC`,
      [userId]
    );
    return { overall, bySetup };
  },

  findFilteredForDashboard: async (clause, args) => {
    const [rows] = await pool.query(
      `SELECT id, exchange, symbol, segment, direction, timeframe, traded_at, sell_at,
              entry_price, exit_price, stop_loss, take_profit, position_size,
              invested_amount, risk_amount, risk_reward_ratio, balance_amount, brokerage,
              pnl, result, setup, emotions, screenshot_path, ai_analysis
       FROM trades ${clause}
       ORDER BY traded_at ASC, id ASC`,
      args
    );
    return rows;
  },

  findFilteredFullAsc: async (clause, args) => {
    const [rows] = await pool.query(
      `SELECT * FROM trades ${clause} ORDER BY traded_at ASC, id ASC`,
      args
    );
    return rows;
  },

  findDistinctFilters: async (userId) => {
    const [symbolRows] = await pool.query(
      'SELECT DISTINCT symbol FROM trades WHERE user_id = ? ORDER BY symbol ASC',
      [userId]
    );
    const [setupRows] = await pool.query(
      "SELECT DISTINCT setup FROM trades WHERE user_id = ? AND setup IS NOT NULL AND TRIM(setup) <> '' ORDER BY setup ASC",
      [userId]
    );
    return {
      symbols: symbolRows.map((r) => r.symbol),
      setups: setupRows.map((r) => r.setup),
    };
  },

  findRecentClosed: async (userId, limit = 40) => {
    const [rows] = await pool.query(
      'SELECT * FROM trades WHERE user_id = ? AND result <> "open" ORDER BY traded_at DESC LIMIT ?',
      [userId, limit]
    );
    return rows;
  },

  countFiltered: async (whereClause, args) => {
    const [[row]] = await pool.query(
      `SELECT COUNT(*) AS total FROM trades WHERE ${whereClause}`,
      args
    );
    return Number(row?.total || 0);
  },

  listSummaries: async (whereClause, args, { limit, offset } = {}) => {
    const hasLimit = limit !== undefined && limit !== null;
    const sql =
      `SELECT id, exchange, symbol, segment, direction, timeframe, traded_at, sell_at,
              entry_price, exit_price, stop_loss, take_profit, position_size,
              invested_amount, risk_amount, risk_reward_ratio, balance_amount, brokerage,
              pnl, result, setup, screenshot_path,
              (ai_analysis IS NOT NULL) AS analyzed
       FROM trades WHERE ${whereClause}
       ORDER BY traded_at DESC, id DESC` + (hasLimit ? ' LIMIT ? OFFSET ?' : '');
    const params = hasLimit ? [...args, Number(limit), Number(offset || 0)] : args;
    const [rows] = await pool.query(sql, params);
    return rows;
  },

  findByIdAndUser: async (id, userId) => {
    const [[row]] = await pool.query(
      'SELECT * FROM trades WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    return row || null;
  },

  findScreenshotByIdAndUser: async (id, userId) => {
    const [[row]] = await pool.query(
      'SELECT screenshot_path FROM trades WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    return row || null;
  },

  create: async (data) => {
    const [result] = await pool.query('INSERT INTO trades SET ?', [data]);
    return result.insertId;
  },

  updateByIdAndUser: async (id, userId, data) => {
    await pool.query('UPDATE trades SET ? WHERE id = ? AND user_id = ?', [data, id, userId]);
  },

  deleteByIdAndUser: async (id, userId) => {
    await pool.query('DELETE FROM trades WHERE id = ? AND user_id = ?', [id, userId]);
  },

  saveAiAnalysis: async (id, userId, analysis) => {
    await pool.query(
      'UPDATE trades SET ai_analysis = ?, ai_analyzed_at = NOW() WHERE id = ? AND user_id = ?',
      [analysis, id, userId]
    );
  },
};
