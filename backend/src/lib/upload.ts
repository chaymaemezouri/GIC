import type { RequestHandler } from 'express';
import multer from 'multer';
import path from 'path';
import { randomUUID } from 'crypto';
import { printUserName } from '../middleware/auth.js';
import { runWithWorkspace } from './workspace.js';
import { uploadDir } from './uploadPaths.js';

/** Multer reprend la main hors du contexte d'authentification. On le rétablit avant la route. */
function keepWorkspace(handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    handler(req, res, (err?: unknown) => {
      if (err) {
        next(err);
        return;
      }
      const user = req.user;
      if (!user?.workspaceId) {
        next();
        return;
      }
      runWithWorkspace(user.workspaceId, user.role || '', () => next(), printUserName(user));
    });
  };
}

function bindUpload(instance: multer.Multer): multer.Multer {
  const single = instance.single.bind(instance);
  const array = instance.array.bind(instance);
  const fields = instance.fields.bind(instance);
  const none = instance.none.bind(instance);
  const any = instance.any.bind(instance);
  instance.single = ((name: string) => keepWorkspace(single(name))) as multer.Multer['single'];
  instance.array = ((name: string, maxCount?: number) => keepWorkspace(array(name, maxCount))) as multer.Multer['array'];
  instance.fields = ((defs: readonly multer.Field[]) => keepWorkspace(fields(defs))) as multer.Multer['fields'];
  instance.none = (() => keepWorkspace(none())) as multer.Multer['none'];
  instance.any = (() => keepWorkspace(any())) as multer.Multer['any'];
  return instance;
}

const ALLOWED = ['.pdf', '.jpg', '.jpeg', '.png', '.docx', '.xlsx', '.svg', '.webp'];

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${randomUUID()}${ext}`);
  },
});

export const upload = bindUpload(multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED.includes(ext)) {
      return cb(new Error('Type de fichier non autorisé (PDF, JPG, PNG, DOCX, XLSX, SVG, WEBP)'));
    }
    cb(null, true);
  },
}));

const EXCEL_EXT = ['.xlsx', '.xls'];

export const uploadExcel = bindUpload(multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!EXCEL_EXT.includes(ext)) {
      return cb(new Error('Format Excel requis (.xlsx ou .xls)'));
    }
    cb(null, true);
  },
}));
