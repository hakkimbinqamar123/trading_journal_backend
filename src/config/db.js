/**
 * Prisma Client singleton, MySQL Decimal/DateTime serialization, and trade/note helpers.
 */
import { PrismaClient } from '@prisma/client';

export function buildDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const host = process.env.DB_HOST || 'localhost';
  const port = process.env.DB_PORT || '3306';
  const user = encodeURIComponent(process.env.DB_USER || 'root');
  const password = process.env.DB_PASSWORD ? `:${encodeURIComponent(process.env.DB_PASSWORD)}` : '';
  const dbName = encodeURIComponent(process.env.DB_NAME || 'trading_journal');
  return `mysql://${user}${password}@${host}:${port}/${dbName}`;
}

const globalForPrisma = globalThis;

export const prisma =
  globalForPrisma.__prismaClient ||
  new PrismaClient({
    datasources: {
      db: {
        url: buildDatabaseUrl(),
      },
    },
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__prismaClient = prisma;
}

const TENANT_MODELS = new Set(['Trade', 'CapitalPlan', 'JournalNote']);
const SINGLE_RECORD_OPS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'update',
  'delete',
  'upsert',
]);
const SCOPED_WHERE_OPS = new Set([
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'deleteMany',
]);

export function assertUserId(userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new Error('Tenant-scoped database access requires a valid userId.');
  }
  return uid;
}

/**
 * Returns a Prisma client scoped to a single authenticated userId.
 * Automatically injects user_id into queries/mutations on tenant models
 * and blocks unscoped single-row operations on models without a unique user_id key.
 */
export function forUser(userId) {
  const uid = assertUserId(userId);

  return prisma.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) {
            return query(args);
          }

          const nextArgs = args ? { ...args } : {};

          if (SINGLE_RECORD_OPS.has(operation)) {
            if (model !== 'CapitalPlan') {
              throw new Error(
                `Unscoped ${operation} is disallowed on ${model}; use user-scoped findFirst/updateMany/deleteMany.`
              );
            }
            nextArgs.where = { ...(nextArgs.where || {}), user_id: uid };
            if (operation === 'upsert') {
              nextArgs.create = { ...(nextArgs.create || {}), user_id: uid };
              if (nextArgs.update && 'user_id' in nextArgs.update) {
                const { user_id: _ignored, ...restUpdate } = nextArgs.update;
                nextArgs.update = restUpdate;
              }
            }
            if (operation === 'update' && nextArgs.data && 'user_id' in nextArgs.data) {
              const { user_id: _ignored, ...restData } = nextArgs.data;
              nextArgs.data = restData;
            }
            return query(nextArgs);
          }

          if (SCOPED_WHERE_OPS.has(operation)) {
            nextArgs.where = { ...(nextArgs.where || {}), user_id: uid };
            if (operation === 'updateMany' && nextArgs.data && 'user_id' in nextArgs.data) {
              const { user_id: _ignored, ...restData } = nextArgs.data;
              nextArgs.data = restData;
            }
            return query(nextArgs);
          }

          if (operation === 'create') {
            nextArgs.data = { ...(nextArgs.data || {}), user_id: uid };
            return query(nextArgs);
          }

          if (operation === 'createMany') {
            if (Array.isArray(nextArgs.data)) {
              nextArgs.data = nextArgs.data.map((row) => ({ ...row, user_id: uid }));
            } else if (nextArgs.data) {
              nextArgs.data = { ...nextArgs.data, user_id: uid };
            }
            return query(nextArgs);
          }

          throw new Error(`Unsupported operation "${operation}" on tenant model ${model}.`);
        },
      },
    },
  });
}

export const toNumber = (val) => {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
};

export function toPrismaDateTime(val) {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date) return val;
  const raw = String(val).trim();
  const normalized = raw.replace(' ', 'T');
  // Treat wall-clock IST DATETIME strings without timezone offset as literal DB DATETIME
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return new Date(`${normalized}T00:00:00Z`);
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) {
    return new Date(`${normalized}:00Z`);
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized)) {
    return new Date(`${normalized}Z`);
  }
  return new Date(raw);
}

export function formatMySqlDateTime(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') return val;
  if (!(val instanceof Date) || Number.isNaN(val.getTime())) return null;
  return val.toISOString().slice(0, 19).replace('T', ' ');
}

export function serializeCapitalPlan(row) {
  if (!row) return null;
  return {
    ...row,
    initial_capital: toNumber(row.initial_capital),
    risk_percent: toNumber(row.risk_percent),
    risk_reward_ratio: toNumber(row.risk_reward_ratio),
  };
}

export function parseScreenshotsList(screenshotPaths, screenshotPath = null, max = 3) {
  let list = [];
  if (Array.isArray(screenshotPaths)) {
    list = screenshotPaths;
  } else if (typeof screenshotPaths === 'string' && screenshotPaths.trim()) {
    try {
      const parsed = JSON.parse(screenshotPaths);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      // ignore invalid JSON
    }
  }
  const clean = [];
  const seen = new Set();
  for (const item of [...list, screenshotPath]) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (name && !seen.has(name)) {
      seen.add(name);
      clean.push(name);
    }
  }
  return clean.slice(0, max);
}

export function serializeNote(row) {
  if (!row) return null;
  let blocks = [];
  if (Array.isArray(row.blocks)) {
    blocks = row.blocks;
  } else if (typeof row.blocks === 'string' && row.blocks.trim()) {
    try {
      const parsed = JSON.parse(row.blocks);
      if (Array.isArray(parsed)) blocks = parsed;
    } catch {
      blocks = [];
    }
  }
  let aiNotes = null;
  let aiSummaryText = row.ai_summary || '';
  if (typeof row.ai_summary === 'string' && row.ai_summary.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(row.ai_summary);
      if (parsed && typeof parsed === 'object' && ('blocks' in parsed || 'summary' in parsed)) {
        aiNotes = {
          headline: parsed.headline || '',
          summary: parsed.summary || '',
          blocks: Array.isArray(parsed.blocks) ? parsed.blocks : [],
        };
        aiSummaryText = parsed.summary || '';
      }
    } catch {
      // plain string summary
    }
  } else if (aiSummaryText) {
    aiNotes = { headline: '', summary: aiSummaryText, blocks: [] };
  }
  return {
    ...row,
    blocks,
    screenshots: parseScreenshotsList(row.screenshot_paths, null, 5),
    ai_summary: aiSummaryText,
    ai_notes: aiNotes,
    pinned: Boolean(row.pinned),
    created_at: formatMySqlDateTime(row.created_at),
    updated_at: formatMySqlDateTime(row.updated_at),
  };
}

export function serializeTrade(row) {
  if (!row) return null;
  const out = { ...row };
  const decimalFields = [
    'entry_price',
    'exit_price',
    'stop_loss',
    'initial_stop_loss',
    'take_profit',
    'position_size',
    'invested_amount',
    'risk_amount',
    'balance_amount',
    'brokerage',
    'pnl',
  ];
  for (const field of decimalFields) {
    if (field in out) {
      out[field] = toNumber(out[field]);
    }
  }
  if ('traded_at' in out && out.traded_at !== undefined) {
    out.traded_at = formatMySqlDateTime(out.traded_at);
  }
  if ('sell_at' in out && out.sell_at !== undefined) {
    out.sell_at = formatMySqlDateTime(out.sell_at);
  }
  if ('ai_analyzed_at' in out && out.ai_analyzed_at !== undefined) {
    out.ai_analyzed_at = formatMySqlDateTime(out.ai_analyzed_at);
  }
  if ('screenshot_path' in out || 'screenshot_paths' in out) {
    const list = parseScreenshotsList(out.screenshot_paths, out.screenshot_path);
    out.screenshots = list;
    if (!out.screenshot_path && list.length > 0) {
      out.screenshot_path = list[0];
    }
  }
  if ('ai_analysis' in out && !('analyzed' in out)) {
    // preserve exact shape unless caller requests analyzed
  }
  return out;
}
