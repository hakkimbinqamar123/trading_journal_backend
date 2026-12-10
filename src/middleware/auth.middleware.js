import { verifyAccessToken } from '../services/auth.service.js';

export function requireAuth(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Authentication required.' });
  try {
    const payload = verifyAccessToken(token);
    req.user = { id: Number(payload.sub), email: payload.email, name: payload.name };
    next();
  } catch {
    return res.status(401).json({ error: 'Access token expired or invalid.' });
  }
}
