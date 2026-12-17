import { notesService } from '../services/notes.service.js';

function getNoteFiles(req) {
  return Array.isArray(req.files?.screenshots) ? req.files.screenshots.slice(0, 5) : [];
}

export const notesController = {
  list: async (req, res, next) => {
    try {
      res.json(await notesService.listNotes(req.user.id, req.query));
    } catch (e) {
      next(e);
    }
  },

  getById: async (req, res, next) => {
    try {
      res.json(await notesService.getNoteById(req.user.id, req.params.id));
    } catch (e) {
      next(e);
    }
  },

  create: async (req, res, next) => {
    try {
      const created = await notesService.createNote(req.user.id, req.body, getNoteFiles(req));
      res.status(201).json(created);
    } catch (e) {
      next(e);
    }
  },

  update: async (req, res, next) => {
    try {
      res.json(await notesService.updateNote(req.user.id, req.params.id, req.body, getNoteFiles(req)));
    } catch (e) {
      next(e);
    }
  },

  remove: async (req, res, next) => {
    try {
      await notesService.deleteNote(req.user.id, req.params.id);
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  },

  aiAssist: async (req, res, next) => {
    try {
      res.json(await notesService.aiAssist(req.user.id, req.body, getNoteFiles(req)));
    } catch (e) {
      next(e);
    }
  },

  generateAiNotes: async (req, res, next) => {
    try {
      res.json(await notesService.generateAndSaveAiNotes(req.user.id, req.params.id, req.body || {}));
    } catch (e) {
      next(e);
    }
  },
};
