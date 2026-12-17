import {
  REFRESH_COOKIE_NAME,
  REFRESH_DAYS,
  authService,
} from '../services/auth.service.js';

function setRefreshCookie(res, token) {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/auth',
    maxAge: REFRESH_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/auth',
  });
}

export const authController = {
  register: async (req, res, next) => {
    try {
      const { accessToken, refreshToken, user } = await authService.register(req.body || {});
      setRefreshCookie(res, refreshToken);
      res.status(201).json({ accessToken, user });
    } catch (e) {
      next(e);
    }
  },

  login: async (req, res, next) => {
    try {
      const { accessToken, refreshToken, user } = await authService.login(req.body || {});
      setRefreshCookie(res, refreshToken);
      res.json({ accessToken, user });
    } catch (e) {
      next(e);
    }
  },

  refresh: async (req, res, next) => {
    try {
      const { accessToken, refreshToken, user } = await authService.refresh(
        req.cookies?.[REFRESH_COOKIE_NAME]
      );
      setRefreshCookie(res, refreshToken);
      res.json({ accessToken, user });
    } catch (e) {
      clearRefreshCookie(res);
      next(e);
    }
  },

  logout: async (req, res, next) => {
    try {
      await authService.logout(req.cookies?.[REFRESH_COOKIE_NAME]);
      clearRefreshCookie(res);
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  },

  logoutAll: async (req, res, next) => {
    try {
      await authService.logoutAll(req.user.id);
      clearRefreshCookie(res);
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  },

  me: async (req, res, next) => {
    try {
      res.json(await authService.getProfile(req.user.id));
    } catch (e) {
      next(e);
    }
  },

  changePassword: async (req, res, next) => {
    try {
      const { accessToken, refreshToken, user } = await authService.changePassword({
        userId: req.user.id,
        currentPassword: req.body?.currentPassword,
        newPassword: req.body?.newPassword,
      });
      setRefreshCookie(res, refreshToken);
      res.json({ accessToken, user });
    } catch (e) {
      next(e);
    }
  },

  forgotPassword: async (req, res, next) => {
    try {
      const origin = req.headers.origin;
      res.json(await authService.forgotPassword({ email: req.body?.email, origin }));
    } catch (e) {
      next(e);
    }
  },

  resetPassword: async (req, res, next) => {
    try {
      res.json(
        await authService.resetPassword({
          token: req.body?.token,
          newPassword: req.body?.newPassword,
        })
      );
    } catch (e) {
      next(e);
    }
  },
};
