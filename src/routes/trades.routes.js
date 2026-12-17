import { Router } from 'express';
import { tradesController } from '../controllers/trades.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { uploadTradeScreenshots } from '../middleware/upload.middleware.js';

export const tradesRouter = Router();
tradesRouter.use(requireAuth);

// Analytics & AI endpoints (must precede /:id)
tradesRouter.get('/stats', tradesController.stats);
tradesRouter.get('/dashboard', tradesController.dashboard);
tradesRouter.post('/chat', tradesController.chat);
tradesRouter.post('/chat/stream', tradesController.chatStream);
tradesRouter.post('/insights', tradesController.insights);
tradesRouter.post('/extract', uploadTradeScreenshots, tradesController.extract);
tradesRouter.get('/live-pnl', tradesController.livePnl);
tradesRouter.post('/live-pnl/ai', tradesController.livePnlAi);
tradesRouter.post('/recalculate', tradesController.recalculateAll);

// Trade CRUD & per-trade AI analysis
tradesRouter.get('/', tradesController.list);
tradesRouter.get('/:id', tradesController.getById);
tradesRouter.post('/', uploadTradeScreenshots, tradesController.create);
tradesRouter.put('/:id', uploadTradeScreenshots, tradesController.update);
tradesRouter.delete('/:id', tradesController.remove);
tradesRouter.post('/:id/analyze', tradesController.analyze);
tradesRouter.post('/:id/trail-sl', tradesController.trailStopLoss);
tradesRouter.post('/:id/close', tradesController.closeTrade);
