import { Router } from 'express';
import { notesController } from '../controllers/notes.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { uploadNoteScreenshots } from '../middleware/upload.middleware.js';

export const notesRouter = Router();
notesRouter.use(requireAuth);

notesRouter.get('/', notesController.list);
notesRouter.post('/ai-assist', uploadNoteScreenshots, notesController.aiAssist);
notesRouter.get('/:id', notesController.getById);
notesRouter.post('/', uploadNoteScreenshots, notesController.create);
notesRouter.put('/:id', uploadNoteScreenshots, notesController.update);
notesRouter.post('/:id/ai-notes', notesController.generateAiNotes);
notesRouter.delete('/:id', notesController.remove);
