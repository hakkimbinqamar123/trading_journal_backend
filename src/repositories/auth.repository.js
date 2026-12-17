import { assertUserId, prisma } from '../config/db.js';

export const authRepository = {
  findUserByEmail: (email) =>
    prisma.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, password_hash: true, created_at: true },
    }),

  findUserById: (id) => {
    const uid = assertUserId(id);
    return prisma.user.findUnique({
      where: { id: uid },
      select: { id: true, name: true, email: true, created_at: true },
    });
  },

  findUserWithPasswordById: (id) => {
    const uid = assertUserId(id);
    return prisma.user.findUnique({
      where: { id: uid },
      select: { id: true, name: true, email: true, password_hash: true, created_at: true },
    });
  },

  createUser: async ({ name, email, passwordHash }) => {
    const user = await prisma.user.create({
      data: { name, email, password_hash: passwordHash },
      select: { id: true },
    });
    return user.id;
  },

  countUsers: () => prisma.user.count(),

  claimOrphanTrades: async (userId) => {
    const uid = assertUserId(userId);
    const colMeta = await prisma.$queryRaw`
      SELECT IS_NULLABLE
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trades' AND COLUMN_NAME = 'user_id'
    `;
    if (colMeta?.[0]?.IS_NULLABLE === 'YES') {
      await prisma.$executeRaw`
        UPDATE trades SET user_id = ${uid} WHERE user_id IS NULL
      `;
      await prisma.$executeRawUnsafe(`ALTER TABLE trades MODIFY COLUMN user_id INT NOT NULL`);
    }
  },

  updatePasswordHash: async (userId, passwordHash) => {
    const uid = assertUserId(userId);
    await prisma.user.update({
      where: { id: uid },
      data: { password_hash: passwordHash },
    });
  },

  insertRefreshToken: async ({ userId, tokenHash, expiresAt }) => {
    const uid = assertUserId(userId);
    await prisma.refreshToken.create({
      data: {
        user_id: uid,
        token_hash: tokenHash,
        expires_at: expiresAt instanceof Date ? expiresAt : new Date(expiresAt),
      },
    });
  },

  findRefreshTokenByHash: (tokenHash) =>
    prisma.refreshToken.findUnique({
      where: { token_hash: tokenHash },
      select: { id: true, user_id: true, expires_at: true, revoked_at: true },
    }),

  revokeRefreshTokenById: async (id) => {
    await prisma.refreshToken.update({
      where: { id: Number(id) },
      data: { revoked_at: new Date() },
    });
  },

  revokeRefreshTokenByHash: async (tokenHash) => {
    await prisma.refreshToken.updateMany({
      where: { token_hash: tokenHash, revoked_at: null },
      data: { revoked_at: new Date() },
    });
  },

  revokeAllUserRefreshTokens: async (userId) => {
    const uid = assertUserId(userId);
    await prisma.refreshToken.updateMany({
      where: { user_id: uid, revoked_at: null },
      data: { revoked_at: new Date() },
    });
  },

  countActiveRefreshTokens: (userId) => {
    const uid = assertUserId(userId);
    return prisma.refreshToken.count({
      where: {
        user_id: uid,
        revoked_at: null,
        expires_at: { gt: new Date() },
      },
    });
  },

  invalidateUnusedResetTokens: async (userId) => {
    const uid = assertUserId(userId);
    await prisma.passwordResetToken.updateMany({
      where: { user_id: uid, used_at: null },
      data: { used_at: new Date() },
    });
  },

  insertPasswordResetToken: async ({ userId, tokenHash, expiresAt }) => {
    const uid = assertUserId(userId);
    await prisma.passwordResetToken.create({
      data: {
        user_id: uid,
        token_hash: tokenHash,
        expires_at: expiresAt instanceof Date ? expiresAt : new Date(expiresAt),
      },
    });
  },

  findPasswordResetTokenByHash: (tokenHash) =>
    prisma.passwordResetToken.findUnique({
      where: { token_hash: tokenHash },
      select: { id: true, user_id: true, expires_at: true, used_at: true },
    }),

  markPasswordResetTokenUsed: async (id) => {
    await prisma.passwordResetToken.update({
      where: { id: Number(id) },
      data: { used_at: new Date() },
    });
  },
};
