import { Router } from 'express';
import { capitalController } from '../controllers/capital.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';

export const capitalRouter = Router();
capitalRouter.use(requireAuth);

capitalRouter.get('/', capitalController.getOverview);
capitalRouter.put('/plan', capitalController.savePlan);
