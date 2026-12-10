import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import multer from 'multer';

export const UPLOAD_DIR = path.resolve('uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const uploadScreenshot = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) =>
      cb(null, crypto.randomUUID() + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    cb(null, ['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype)),
});

export const removeUploadedFile = (name) =>
  name && fs.promises.unlink(path.join(UPLOAD_DIR, name)).catch(() => {});
