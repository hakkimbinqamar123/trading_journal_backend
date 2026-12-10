import { pool } from './db.js';

async function addColumnIfMissing(table, column, definition) {
  const [cols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (cols.length === 0) {
    await pool.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id              INT AUTO_INCREMENT PRIMARY KEY,
      name            VARCHAR(100) NOT NULL,
      email           VARCHAR(190) NOT NULL UNIQUE,
      password_hash   VARCHAR(255) NOT NULL,
      created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id              INT AUTO_INCREMENT PRIMARY KEY,
      user_id         INT NOT NULL,
      token_hash      CHAR(64) NOT NULL UNIQUE,
      expires_at      DATETIME NOT NULL,
      revoked_at      DATETIME NULL,
      created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_rt_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS capital_plans (
      id                 INT AUTO_INCREMENT PRIMARY KEY,
      user_id            INT NOT NULL UNIQUE,
      initial_capital    DECIMAL(18,2) NOT NULL DEFAULT 100000.00,
      risk_percent       DECIMAL(6,2)  NOT NULL DEFAULT 1.00,
      risk_reward_ratio  DECIMAL(8,2)  NOT NULL DEFAULT 2.00,
      max_trades         INT           NOT NULL DEFAULT 5,
      currency           VARCHAR(12)   NOT NULL DEFAULT '₹',
      updated_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await addColumnIfMissing('trades', 'user_id', 'INT NULL AFTER id, ADD INDEX idx_user_id (user_id)');
  await addColumnIfMissing('trades', 'exchange', "VARCHAR(10) NOT NULL DEFAULT 'NSE' AFTER user_id");
  await addColumnIfMissing('trades', 'segment', 'VARCHAR(32) NULL AFTER symbol');
  await addColumnIfMissing('trades', 'invested_amount', 'DECIMAL(18,2) NULL AFTER position_size');
  await addColumnIfMissing('trades', 'risk_amount', 'DECIMAL(18,2) NULL AFTER invested_amount');
  await addColumnIfMissing('trades', 'risk_reward_ratio', 'VARCHAR(16) NULL AFTER risk_amount');
  await addColumnIfMissing('trades', 'balance_amount', 'DECIMAL(18,2) NULL AFTER risk_reward_ratio');
  await addColumnIfMissing('trades', 'brokerage', 'DECIMAL(18,2) NULL AFTER balance_amount');
  await addColumnIfMissing('trades', 'initial_stop_loss', 'DECIMAL(18,6) NULL AFTER stop_loss');
  await addColumnIfMissing('trades', 'trailing_sl_history', 'MEDIUMTEXT NULL AFTER take_profit');
  await addColumnIfMissing('trades', 'sell_at', 'DATETIME NULL AFTER traded_at');
}
