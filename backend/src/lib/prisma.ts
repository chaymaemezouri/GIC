import { PrismaClient } from '@prisma/client';
import { bindCurrentWorkspace, extendWithWorkspace } from './workspace.js';

const base = extendWithWorkspace(new PrismaClient());
const originalTransaction = base.$transaction.bind(base);

base.$transaction = ((...args: unknown[]) => {
  const first = args[0];
  if (typeof first === 'function') {
    args[0] = bindCurrentWorkspace(first as (...args: never[]) => unknown);
  }
  return (originalTransaction as (...inner: unknown[]) => unknown)(...args);
}) as typeof base.$transaction;

export const prisma = base;
