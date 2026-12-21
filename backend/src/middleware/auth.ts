import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../lib/prisma.js';
import { DEMO_WORKSPACE, runWithWorkspace } from '../lib/workspace.js';
import { readAccessGrants, type AccessGrants } from '../lib/accessGrants.js';

export type AuthUser = {
  id: string;
  email: string;
  role: string;
  workspaceId?: string;
  accessModules?: string[] | null;
  accessGrants?: AccessGrants | null;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
};

export function printUserName(user?: {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  username?: string | null;
} | null) {
  const name = `${user?.firstName || ''} ${user?.lastName || ''}`.trim();
  return name || String(user?.email || user?.username || '').trim();
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Authentification requise' });
  }
  try {
    const token = header.slice(7);
    const secret = process.env.JWT_SECRET || 'dev';
    const payload = jwt.verify(token, secret) as AuthUser;
    let workspaceId = payload.workspaceId;
    let firstName = payload.firstName || '';
    let lastName = payload.lastName || '';
    let username = payload.username || '';
    try {
      const rows = await prisma.$queryRawUnsafe<{
        workspaceId: string | null;
        firstName: string | null;
        lastName: string | null;
        username: string | null;
      }[]>(
        'SELECT workspaceId, firstName, lastName, username FROM User WHERE id = ? LIMIT 1',
        payload.id,
      );
      const row = rows[0];
      if (!workspaceId) workspaceId = row?.workspaceId || DEMO_WORKSPACE;
      firstName = row?.firstName || firstName;
      lastName = row?.lastName || lastName;
      username = row?.username || username;
    } catch {
      if (!workspaceId) workspaceId = DEMO_WORKSPACE;
    }
    const accessGrants = await readAccessGrants(payload.id);
    req.user = { ...payload, workspaceId, accessGrants, firstName, lastName, username };
    runWithWorkspace(workspaceId, payload.role, () => next(), printUserName(req.user));
  } catch {
    return res.status(401).json({ message: 'Session expirée ou invalide' });
  }
}
