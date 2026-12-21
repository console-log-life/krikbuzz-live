import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { User, type Role } from '../models/user.js';
import { forbidden, unauthorized } from '../util/errors.js';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export interface TokenPayload {
  sub: string;
  email: string;
  name: string;
  role: Role;
}

export function signToken(payload: TokenPayload): string {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: env.jwtExpiresIn } as jwt.SignOptions);
}

export function verifyToken(token: string): TokenPayload {
  return jwt.verify(token, env.jwtSecret) as TokenPayload;
}

function bearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

/** Rejects the request unless a valid bearer token is present. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  try {
    const token = bearer(req);
    if (!token) throw unauthorized('Missing bearer token.');

    let payload: TokenPayload;
    try {
      payload = verifyToken(token);
    } catch {
      throw unauthorized('Token is invalid or expired.');
    }

    // The role is re-read from the database, so a revoked admin cannot keep
    // using an old token.
    const user = await User.findById(payload.sub).lean();
    if (!user) throw unauthorized('Account no longer exists.');

    req.user = { id: String(user._id), email: user.email, name: user.name, role: user.role as Role };
    next();
  } catch (err) {
    next(err);
  }
};

/** Attaches req.user when a token is present, but never rejects. */
export const optionalAuth: RequestHandler = async (req, res, next) => {
  if (!bearer(req)) {
    next();
    return;
  }
  await requireAuth(req, res, next as NextFunction);
};

/** Server-side role check. The UI hiding a button is never the control. */
export function requireRole(role: Role): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      next(unauthorized('Missing bearer token.'));
      return;
    }
    if (req.user.role !== role) {
      next(forbidden(`This action requires the ${role} role.`));
      return;
    }
    next();
  };
}

export const requireAdmin = requireRole('admin');
