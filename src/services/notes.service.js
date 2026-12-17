import { parseScreenshotsList } from '../config/db.js';
import { UPLOAD_DIR, removeUploadedFiles } from '../middleware/upload.middleware.js';
import { notesRepository } from '../repositories/notes.repository.js';
import { createError } from '../utils/appError.js';
import { aiService } from './ai.service.js';

const MAX_NOTE_IMAGES = 5;
const VALID_BLOCK_TYPES = new Set(['heading', 'paragraph', 'points', 'highlight']);
const VALID_HIGHLIGHT_TONES = new Set(['accent', 'win', 'warn', 'loss']);

export function normalizeNoteBlocks(rawBlocks) {
  let arr = rawBlocks;
  if (typeof rawBlocks === 'string') {
    const trimmed = rawBlocks.trim();
    if (!trimmed) return [];
    try {
      arr = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];

  const out = [];
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (!item || typeof item !== 'object') continue;
    const type = VALID_BLOCK_TYPES.has(item.type) ? item.type : 'paragraph';
    const id = String(item.id || `b-${i + 1}`);

    if (type === 'points') {
      const rawItems = Array.isArray(item.items)
        ? item.items
        : typeof item.text === 'string'
        ? item.text.split(/\r?\n/)
        : [];
      const items = rawItems
        .map((s) => String(s || '').replace(/^\s*[-*•]\s*/, '').trim())
        .filter(Boolean);
      if (items.length || item.keepEmpty) {
        out.push({ id, type: 'points', title: String(item.title || '').trim(), items });
      }
    } else if (type === 'highlight') {
      const text = String(item.text || '').trim();
      const tone = VALID_HIGHLIGHT_TONES.has(item.tone) ? item.tone : 'accent';
      const title = String(item.title || '').trim();
      if (text || title || item.keepEmpty) {
        out.push({ id, type: 'highlight', tone, title, text });
      }
    } else {
      const text = String(item.text || '').trim();
      if (text || item.keepEmpty) {
        out.push({ id, type, text });
      }
    }
  }
  return out;
}

function parseRetainedScreenshots(raw, allowed) {
  if (raw === undefined || raw === null) return null;
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  const allowedSet = new Set(allowed);
  const out = [];
  const seen = new Set();
  for (const name of list) {
    if (typeof name === 'string' && allowedSet.has(name) && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out.slice(0, MAX_NOTE_IMAGES);
}

function serializeAiNotesPayload(rawAiNotes, rawAiSummary) {
  if (rawAiNotes !== undefined) {
    let parsed = rawAiNotes;
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        parsed = null;
      }
    }
    if (parsed && typeof parsed === 'object') {
      const blocks = normalizeNoteBlocks(parsed.blocks || []);
      const summary = String(parsed.summary || '').trim();
      const headline = String(parsed.headline || '').trim();
      if (!blocks.length && !summary && !headline) return null;
      return JSON.stringify({ headline, summary, blocks });
    }
    if (rawAiNotes === null) return null;
  }
  if (rawAiSummary !== undefined) {
    return rawAiSummary ? String(rawAiSummary).trim() : null;
  }
  return undefined;
}

export const notesService = {
  listNotes: async (userId, { search = '', category = '' } = {}) => {
    return notesRepository.listByUser({ userId, search, category });
  },

  getNoteById: async (userId, id) => {
    const note = await notesRepository.findByIdAndUser(id, userId);
    if (!note) throw createError('Note not found', 404);
    return note;
  },

  createNote: async (userId, body = {}, files = []) => {
    const uploadedNames = (Array.isArray(files) ? files : []).map((f) => f.filename).slice(0, MAX_NOTE_IMAGES);
    const headline = String(body.headline || '').trim();
    if (!headline) {
      await removeUploadedFiles(uploadedNames);
      throw createError('Headline is required.', 400);
    }

    const blocks = normalizeNoteBlocks(body.blocks);
    const category = body.category ? String(body.category).trim().slice(0, 64) : null;
    const ai_summary = serializeAiNotesPayload(body.ai_notes, body.ai_summary) ?? null;
    const pinned = body.pinned === true || body.pinned === 'true';

    const id = await notesRepository.create(userId, {
      headline: headline.slice(0, 255),
      category,
      blocks: blocks.length ? JSON.stringify(blocks) : null,
      screenshot_paths: uploadedNames.length ? JSON.stringify(uploadedNames) : null,
      ai_summary,
      pinned,
    });
    return notesRepository.findByIdAndUser(id, userId);
  },

  updateNote: async (userId, id, body = {}, files = []) => {
    const uploadedNames = (Array.isArray(files) ? files : []).map((f) => f.filename).slice(0, MAX_NOTE_IMAGES);
    const existing = await notesRepository.findByIdAndUser(id, userId);
    if (!existing) {
      await removeUploadedFiles(uploadedNames);
      throw createError('Note not found', 404);
    }

    const patch = {};
    if (body.headline !== undefined) {
      const headline = String(body.headline || '').trim();
      if (!headline) {
        await removeUploadedFiles(uploadedNames);
        throw createError('Headline is required.', 400);
      }
      patch.headline = headline.slice(0, 255);
    }
    if (body.category !== undefined) {
      patch.category = body.category ? String(body.category).trim().slice(0, 64) : null;
    }
    if (body.blocks !== undefined) {
      const blocks = normalizeNoteBlocks(body.blocks);
      patch.blocks = blocks.length ? JSON.stringify(blocks) : null;
    }
    if (body.ai_notes !== undefined || body.ai_summary !== undefined) {
      patch.ai_summary = serializeAiNotesPayload(body.ai_notes, body.ai_summary) ?? null;
    }
    if (body.pinned !== undefined) {
      patch.pinned = body.pinned === true || body.pinned === 'true';
    }

    const existingList = existing.screenshots || [];
    const retained = parseRetainedScreenshots(body.existing_screenshots, existingList);
    const nextScreenshots =
      retained !== null
        ? [...retained, ...uploadedNames].slice(0, MAX_NOTE_IMAGES)
        : uploadedNames.length
        ? [...existingList, ...uploadedNames].slice(0, MAX_NOTE_IMAGES)
        : existingList;

    const screenshotsChanged = retained !== null || uploadedNames.length > 0;
    if (screenshotsChanged) {
      patch.screenshot_paths = nextScreenshots.length ? JSON.stringify(nextScreenshots) : null;
    }

    await notesRepository.updateByIdAndUser(id, userId, patch);

    if (screenshotsChanged) {
      const keepSet = new Set(nextScreenshots);
      const removedOld = existingList.filter((name) => !keepSet.has(name));
      const excessUploads = uploadedNames.filter((name) => !keepSet.has(name));
      await removeUploadedFiles([...removedOld, ...excessUploads]);
    }

    return notesRepository.findByIdAndUser(id, userId);
  },

  deleteNote: async (userId, id) => {
    const existing = await notesRepository.findScreenshotsByIdAndUser(id, userId);
    if (!existing) throw createError('Note not found', 404);
    const files = parseScreenshotsList(existing.screenshot_paths, null, MAX_NOTE_IMAGES);
    await notesRepository.deleteByIdAndUser(id, userId);
    await removeUploadedFiles(files);
  },

  aiAssist: async (userId, body = {}, files = []) => {
    const uploadedNames = (Array.isArray(files) ? files : []).map((f) => f.filename).slice(0, MAX_NOTE_IMAGES);
    try {
      const action = String(body.action || 'draft');
      const headline = String(body.headline || '').trim();
      const category = String(body.category || '').trim();
      const prompt = String(body.prompt || '').trim();
      const blocks = normalizeNoteBlocks(body.blocks);

      let savedNames = [];
      if (body.existing_screenshots) {
        let parsed = [];
        try {
          parsed = JSON.parse(body.existing_screenshots);
        } catch {
          parsed = [];
        }
        if (body.note_id) {
          const existing = await notesRepository.findByIdAndUser(body.note_id, userId).catch(() => null);
          if (existing) {
            const allowed = new Set(existing.screenshots || []);
            savedNames = (Array.isArray(parsed) ? parsed : []).filter((n) => allowed.has(n));
          }
        }
      }

      const allNames = [...savedNames, ...uploadedNames].slice(0, MAX_NOTE_IMAGES);
      const result = await aiService.assistNote({
        action,
        headline,
        category,
        blocks,
        prompt,
        screenshotDir: UPLOAD_DIR,
        filenames: allNames,
      });

      return {
        headline: result.headline || headline,
        blocks: normalizeNoteBlocks(result.blocks || []),
        summary: result.summary || '',
      };
    } finally {
      await removeUploadedFiles(uploadedNames);
    }
  },

  generateAndSaveAiNotes: async (userId, id, { action = '', prompt = '' } = {}) => {
    const existing = await notesRepository.findByIdAndUser(id, userId);
    if (!existing) throw createError('Note not found', 404);

    const effectiveAction =
      action || (existing.screenshots?.length && (!existing.blocks?.length || prompt === '') ? 'read_screenshots' : 'draft');

    const result = await aiService.assistNote({
      action: effectiveAction,
      headline: existing.headline,
      category: existing.category || '',
      blocks: existing.blocks || [],
      prompt:
        prompt ||
        'Generate structured key points, clear observations, and actionable highlight takeaways based on the note headline, content, and any attached screenshots.',
      screenshotDir: UPLOAD_DIR,
      filenames: existing.screenshots || [],
    });

    const aiNotes = {
      headline: String(result.headline || existing.headline || '').trim(),
      summary: String(result.summary || '').trim(),
      blocks: normalizeNoteBlocks(result.blocks || []),
    };
    if (!aiNotes.blocks.length && !aiNotes.summary) {
      throw createError('AI did not return any note blocks or summary. Please try again.', 502);
    }

    await notesRepository.updateByIdAndUser(id, userId, {
      ai_summary: JSON.stringify(aiNotes),
    });

    return notesRepository.findByIdAndUser(id, userId);
  },
};
