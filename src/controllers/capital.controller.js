import { capitalService } from '../services/capital.service.js';

export const capitalController = {
  getOverview: async (req, res, next) => {
    try {
      res.json(await capitalService.getCapitalOverview(req.user.id));
    } catch (e) {
      next(e);
    }
  },

  savePlan: async (req, res, next) => {
    try {
      res.json(await capitalService.savePlan(req.user.id, req.body));
    } catch (e) {
      next(e);
    }
  },
};
