import { prisma } from './db.js';

async function addColumnIfMissing(table, column, definition) {
  const cols = await prisma.$queryRaw`
    SELECT COLUMN_NAME
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${table} AND COLUMN_NAME = ${column}
  `;
  if (cols.length === 0) {
    await prisma.$executeRawUnsafe(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export async function ensureSchema() {
  await prisma.$connect();

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS users (
      id              INT AUTO_INCREMENT PRIMARY KEY,
      name            VARCHAR(100) NOT NULL,
      email           VARCHAR(190) NOT NULL UNIQUE,
      password_hash   VARCHAR(255) NOT NULL,
      created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await prisma.$executeRawUnsafe(`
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

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id              INT AUTO_INCREMENT PRIMARY KEY,
      user_id         INT NOT NULL,
      token_hash      CHAR(64) NOT NULL UNIQUE,
      expires_at      DATETIME NOT NULL,
      used_at         DATETIME NULL,
      created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_prt_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await prisma.$executeRawUnsafe(`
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

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS trades (
      id                   INT AUTO_INCREMENT PRIMARY KEY,
      user_id              INT NOT NULL,
      exchange             VARCHAR(10) NOT NULL DEFAULT 'NSE',
      symbol               VARCHAR(64) NOT NULL,
      segment              VARCHAR(32) NULL,
      direction            VARCHAR(10) NOT NULL DEFAULT 'long',
      timeframe            VARCHAR(32) NULL,
      traded_at            DATETIME NOT NULL,
      sell_at              DATETIME NULL,
      entry_price          DECIMAL(18,6) NULL,
      exit_price           DECIMAL(18,6) NULL,
      stop_loss            DECIMAL(18,6) NULL,
      initial_stop_loss    DECIMAL(18,6) NULL,
      take_profit          DECIMAL(18,6) NULL,
      trailing_sl_history  MEDIUMTEXT NULL,
      position_size        DECIMAL(18,4) NULL,
      invested_amount      DECIMAL(18,2) NULL,
      risk_amount          DECIMAL(18,2) NULL,
      risk_reward_ratio    VARCHAR(16) NULL,
      balance_amount       DECIMAL(18,2) NULL,
      brokerage            DECIMAL(18,2) NULL,
      pnl                  DECIMAL(18,2) NULL,
      result               VARCHAR(16) NOT NULL DEFAULT 'open',
      setup                VARCHAR(120) NULL,
      reason               TEXT NULL,
      outcome_notes        TEXT NULL,
      emotions             VARCHAR(120) NULL,
      screenshot_path      VARCHAR(255) NULL,
      screenshot_paths     TEXT NULL,
      ai_analysis          MEDIUMTEXT NULL,
      ai_analyzed_at       DATETIME NULL,
      created_at           TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at           TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_user_id (user_id),
      INDEX idx_user_traded_at (user_id, traded_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await addColumnIfMissing('trades', 'user_id', 'INT NULL AFTER id, ADD INDEX idx_user_id (user_id)');

  // Assign any legacy orphan trades to the earliest registered user, then enforce NOT NULL
  const orphanRows = await prisma.$queryRaw`
    SELECT COUNT(*) AS cnt FROM trades WHERE user_id IS NULL
  `;
  const orphanCount = Number(orphanRows?.[0]?.cnt || 0);
  if (orphanCount > 0) {
    const firstUsers = await prisma.$queryRaw`
      SELECT id FROM users ORDER BY id ASC LIMIT 1
    `;
    const firstUserId = firstUsers?.[0]?.id;
    if (firstUserId) {
      await prisma.$executeRaw`
        UPDATE trades SET user_id = ${Number(firstUserId)} WHERE user_id IS NULL
      `;
    } else {
      console.warn(
        `[migrate] Found ${orphanCount} legacy trades with NULL user_id and no registered users yet; keeping trades.user_id nullable until a user exists.`
      );
    }
  }

  const remainingOrphans = await prisma.$queryRaw`
    SELECT COUNT(*) AS cnt FROM trades WHERE user_id IS NULL
  `;
  if (Number(remainingOrphans?.[0]?.cnt || 0) === 0) {
    const colMeta = await prisma.$queryRaw`
      SELECT IS_NULLABLE
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trades' AND COLUMN_NAME = 'user_id'
    `;
    if (colMeta?.[0]?.IS_NULLABLE === 'YES') {
      await prisma.$executeRawUnsafe(`ALTER TABLE trades MODIFY COLUMN user_id INT NOT NULL`);
    }
  }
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
  await addColumnIfMissing('trades', 'screenshot_paths', 'TEXT NULL AFTER screenshot_path');

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS journal_notes (
      id               INT AUTO_INCREMENT PRIMARY KEY,
      user_id          INT NOT NULL,
      headline         VARCHAR(255) NOT NULL,
      category         VARCHAR(64) NULL,
      blocks           MEDIUMTEXT NULL,
      screenshot_paths TEXT NULL,
      ai_summary       MEDIUMTEXT NULL,
      pinned           BOOLEAN NOT NULL DEFAULT FALSE,
      created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_notes_user_updated (user_id, updated_at),
      INDEX idx_notes_user_headline (user_id, headline),
      CONSTRAINT fk_notes_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}
