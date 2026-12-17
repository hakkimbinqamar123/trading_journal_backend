import { assertUserId, forUser, serializeNote } from '../config/db.js';

export const notesRepository = {
  listByUser: async ({ userId, search = '', category = '' } = {}) => {
    const uid = assertUserId(userId);
    const where = { user_id: uid };
    const cleanSearch = String(search || '').trim();
    if (cleanSearch) {
      where.headline = { contains: cleanSearch };
    }
    const cleanCat = String(category || '').trim();
    if (cleanCat && cleanCat !== 'All') {
      where.category = cleanCat;
    }

    const rows = await forUser(uid).journalNote.findMany({
      where,
      orderBy: [{ pinned: 'desc' }, { updated_at: 'desc' }, { id: 'desc' }],
    });
    return rows.map(serializeNote);
  },

  findByIdAndUser: async (id, userId) => {
    const uid = assertUserId(userId);
    const row = await forUser(uid).journalNote.findFirst({
      where: { id: Number(id), user_id: uid },
    });
    return serializeNote(row);
  },

  findScreenshotsByIdAndUser: (id, userId) => {
    const uid = assertUserId(userId);
    return forUser(uid).journalNote.findFirst({
      where: { id: Number(id), user_id: uid },
      select: { screenshot_paths: true },
    });
  },

  create: async (userId, data) => {
    const uid = assertUserId(userId);
    const created = await forUser(uid).journalNote.create({
      data: { ...data, user_id: uid },
      select: { id: true },
    });
    return created.id;
  },

  updateByIdAndUser: async (id, userId, data) => {
    const uid = assertUserId(userId);
    const { user_id: _ignored, ...cleanData } = data || {};
    if (!Object.keys(cleanData).length) return;
    await forUser(uid).journalNote.updateMany({
      where: { id: Number(id), user_id: uid },
      data: cleanData,
    });
  },

  deleteByIdAndUser: async (id, userId) => {
    const uid = assertUserId(userId);
    await forUser(uid).journalNote.deleteMany({
      where: { id: Number(id), user_id: uid },
    });
  },
};
