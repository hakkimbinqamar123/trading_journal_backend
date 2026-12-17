import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { authRepository } from '../repositories/auth.repository.js';
import { mailService } from './mail.service.js';
import { createError } from '../utils/appError.js';

const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;

const ACCESS_EXPIRES = process.env.JWT_ACCESS_EXPIRES || '15m';
export const REFRESH_DAYS = Math.max(1, Number(process.env.JWT_REFRESH_EXPIRES_DAYS) || 7);
export const REFRESH_COOKIE_NAME = 'refreshToken';

function getAccessSecret() {
  return process.env.JWT_ACCESS_SECRET || 'dev-insecure-access-secret-change-me';
}

function getRefreshSecret() {
  return process.env.JWT_REFRESH_SECRET || 'dev-insecure-refresh-secret-change-me';
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export async function hashPassword(password) {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, type: 'access' },
    getAccessSecret(),
    { expiresIn: ACCESS_EXPIRES }
  );
}

export function signRefreshToken(user) {
  return jwt.sign(
    { sub: user.id, jti: crypto.randomUUID(), type: 'refresh' },
    getRefreshSecret(),
    { expiresIn: `${REFRESH_DAYS}d` }
  );
}

export function verifyAccessToken(token) {
  const payload = jwt.verify(token, getAccessSecret());
  if (payload?.type !== 'access') throw new Error('Invalid token type');
  return payload;
}

export function verifyRefreshToken(token) {
  const payload = jwt.verify(token, getRefreshSecret());
  if (payload?.type !== 'refresh') throw new Error('Invalid token type');
  return payload;
}

async function createSession(user) {
  const accessToken = signAccessToken(user);
  const refreshToken = signRefreshToken(user);
  const tokenHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_DAYS * 24 * 60 * 60 * 1000);

  await authRepository.insertRefreshToken({
    userId: user.id,
    tokenHash,
    expiresAt,
  });

  return {
    accessToken,
    refreshToken,
    user: { id: user.id, name: user.name, email: user.email, created_at: user.created_at },
  };
}

export const authService = {
  register: async ({ name, email, password }) => {
    const cleanName = String(name || '').trim();
    const cleanEmail = normalizeEmail(email);
    const rawPassword = String(password || '');

    if (!cleanName || !cleanEmail || !cleanEmail.includes('@')) {
      throw createError('Valid name and email are required.', 400);
    }
    if (rawPassword.length < 8) {
      throw createError('Password must be at least 8 characters.', 400);
    }

    const existing = await authRepository.findUserByEmail(cleanEmail);
    if (existing) {
      throw createError('An account with this email already exists.', 409);
    }

    const passwordHash = await hashPassword(rawPassword);
    const userId = await authRepository.createUser({
      name: cleanName,
      email: cleanEmail,
      passwordHash,
    });

    if ((await authRepository.countUsers()) === 1) {
      await authRepository.claimOrphanTrades(userId);
    }

    const user = await authRepository.findUserById(userId);
    return createSession(user);
  },

  login: async ({ email, password }) => {
    const cleanEmail = normalizeEmail(email);
    const rawPassword = String(password || '');
    if (!cleanEmail || !rawPassword) {
      throw createError('Email and password are required.', 400);
    }

    const user = await authRepository.findUserByEmail(cleanEmail);
    if (!user || !(await verifyPassword(rawPassword, user.password_hash))) {
      throw createError('Invalid email or password.', 401);
    }

    return createSession(user);
  },

  refresh: async (refreshToken) => {
    if (!refreshToken) {
      throw createError('No refresh token.', 401);
    }

    let payload;
    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      throw createError('Invalid or expired refresh token.', 401);
    }

    const row = await authRepository.findRefreshTokenByHash(hashToken(refreshToken));
    if (!row) {
      throw createError('Refresh session not found.', 401);
    }

    if (row.revoked_at) {
      await authRepository.revokeAllUserRefreshTokens(row.user_id);
      throw createError('Session revoked for security. Please log in again.', 401);
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw createError('Refresh token expired. Please log in again.', 401);
    }

    await authRepository.revokeRefreshTokenById(row.id);

    const user = await authRepository.findUserById(payload.sub);
    if (!user) {
      throw createError('User not found.', 401);
    }

    return createSession(user);
  },

  logout: async (refreshToken) => {
    if (refreshToken) {
      await authRepository.revokeRefreshTokenByHash(hashToken(refreshToken));
    }
  },

  logoutAll: async (userId) => {
    await authRepository.revokeAllUserRefreshTokens(userId);
  },

  getProfile: async (userId) => {
    const user = await authRepository.findUserById(userId);
    if (!user) throw createError('User not found.', 404);
    const activeSessions = await authRepository.countActiveRefreshTokens(userId);
    return { user, active_sessions: activeSessions };
  },

  changePassword: async ({ userId, currentPassword, newPassword }) => {
    const rawCurrent = String(currentPassword || '');
    const rawNew = String(newPassword || '');
    if (rawNew.length < 8) {
      throw createError('New password must be at least 8 characters.', 400);
    }

    const user = await authRepository.findUserWithPasswordById(userId);
    if (!user || !(await verifyPassword(rawCurrent, user.password_hash))) {
      throw createError('Current password is incorrect.', 401);
    }

    const nextHash = await hashPassword(rawNew);
    await authRepository.updatePasswordHash(userId, nextHash);
    await authRepository.revokeAllUserRefreshTokens(userId);
    return createSession(user);
  },

  forgotPassword: async ({ email, origin } = {}) => {
    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw createError('Please enter a valid email address.', 400);
    }

    const genericMessage = 'If an account exists for that email, a password reset link has been sent.';
    const user = await authRepository.findUserByEmail(cleanEmail);
    if (!user) {
      return { message: genericMessage };
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

    await authRepository.invalidateUnusedResetTokens(user.id);
    await authRepository.insertPasswordResetToken({
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    const baseOrigin = String(process.env.CLIENT_ORIGIN || origin || 'http://localhost:5173').replace(/\/+$/, '');
    const resetLink = `${baseOrigin}/#reset-password/${rawToken}`;

    const mailResult = await mailService.sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      resetLink,
    });

    if (!mailResult.sent && process.env.NODE_ENV !== 'production') {
      return {
        message: 'SMTP is not configured in server/.env yet — use the reset link below for local testing:',
        devResetLink: resetLink,
      };
    }

    return { message: genericMessage };
  },

  resetPassword: async ({ token, newPassword } = {}) => {
    const rawToken = String(token || '').trim();
    const rawPassword = String(newPassword || '');
    if (!rawToken) {
      throw createError('Reset token is required.', 400);
    }
    if (rawPassword.length < 8) {
      throw createError('New password must be at least 8 characters.', 400);
    }

    const row = await authRepository.findPasswordResetTokenByHash(hashToken(rawToken));
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
      throw createError('Reset link is invalid or has expired. Please request a new one.', 400);
    }

    const nextHash = await hashPassword(rawPassword);
    await authRepository.updatePasswordHash(row.user_id, nextHash);
    await authRepository.markPasswordResetTokenUsed(row.id);
    await authRepository.revokeAllUserRefreshTokens(row.user_id);

    return { message: 'Password reset successfully. Please sign in with your new password.' };
  },
};
