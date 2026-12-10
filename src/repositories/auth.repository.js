import { pool } from '../config/db.js';

export const authRepository = {
  findUserByEmail: async (email) => {
    const [[row]] = await pool.query(
      'SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?',
      [email]
    );
    return row || null;
  },

  findUserById: async (id) => {
    const [[row]] = await pool.query(
      'SELECT id, name, email, created_at FROM users WHERE id = ?',
      [id]
    );
    return row || null;
  },

  findUserWithPasswordById: async (id) => {
    const [[row]] = await pool.query(
      'SELECT id, name, email, password_hash, created_at FROM users WHERE id = ?',
      [id]
    );
    return row || null;
  },

  createUser: async ({ name, email, passwordHash }) => {
    const [result] = await pool.query(
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
      [name, email, passwordHash]
    );
    return result.insertId;
  },

  countUsers: async () => {
    const [[row]] = await pool.query('SELECT COUNT(*) AS cnt FROM users');
    return Number(row?.cnt || 0);
  },

  claimOrphanTrades: async (userId) => {
    await pool.query('UPDATE trades SET user_id = ? WHERE user_id IS NULL', [userId]);
  },

  updatePasswordHash: async (userId, passwordHash) => {
    await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, userId]);
  },

  insertRefreshToken: async ({ userId, tokenHash, expiresAt }) => {
    await pool.query(
      'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
      [userId, tokenHash, expiresAt]
    );
  },

  findRefreshTokenByHash: async (tokenHash) => {
    const [[row]] = await pool.query(
      'SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = ?',
      [tokenHash]
    );
    return row || null;
  },

  revokeRefreshTokenById: async (id) => {
    await pool.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = ?', [id]);
  },

  revokeRefreshTokenByHash: async (tokenHash) => {
    await pool.query(
      'UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = ? AND revoked_at IS NULL',
      [tokenHash]
    );
  },

  revokeAllUserRefreshTokens: async (userId) => {
    await pool.query(
      'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL',
      [userId]
    );
  },

  countActiveRefreshTokens: async (userId) => {
    const [[row]] = await pool.query(
      'SELECT COUNT(*) AS active_sessions FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > NOW()',
      [userId]
    );
    return Number(row?.active_sessions || 0);
  },
};
