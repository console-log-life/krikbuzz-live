import bcrypt from 'bcryptjs';
import { User, toPublicUser, type PublicUser } from '../models/user.js';
import { signToken } from '../middleware/auth.js';
import { conflict, unauthorized } from '../util/errors.js';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';

const SALT_ROUNDS = 10;

export interface AuthResult {
  token: string;
  user: PublicUser;
}

function issue(user: { _id: unknown; email: string; name: string; role: string }): AuthResult {
  const publicUser = toPublicUser(user);
  return {
    token: signToken({
      sub: publicUser.id,
      email: publicUser.email,
      name: publicUser.name,
      role: publicUser.role,
    }),
    user: publicUser,
  };
}

/** Signs up a fan. Admin accounts are only created by the startup seed. */
export async function signup(input: {
  email: string;
  password: string;
  name: string;
}): Promise<AuthResult> {
  const email = input.email.toLowerCase().trim();
  const existing = await User.findOne({ email }).lean();
  if (existing) throw conflict('email_taken', 'An account with that email already exists.');

  const passwordHash = await bcrypt.hash(input.password, SALT_ROUNDS);
  try {
    const user = await User.create({ email, passwordHash, name: input.name.trim(), role: 'fan' });
    return issue(user.toObject());
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw conflict('email_taken', 'An account with that email already exists.');
    }
    throw err;
  }
}

export async function login(input: { email: string; password: string }): Promise<AuthResult> {
  const email = input.email.toLowerCase().trim();
  const user = await User.findOne({ email });
  // The same error either way, so the endpoint does not reveal which emails exist.
  if (!user) throw unauthorized('Email or password is incorrect.');

  const ok = await bcrypt.compare(input.password, user.passwordHash);
  if (!ok) throw unauthorized('Email or password is incorrect.');

  return issue(user.toObject());
}

/** Creates the admin account from the environment, or promotes it if it exists. */
export async function seedAdmin(): Promise<void> {
  const email = env.adminEmail.toLowerCase().trim();
  if (!email || !env.adminPassword) {
    logger.warn('admin seed skipped: ADMIN_EMAIL or ADMIN_PASSWORD is not set');
    return;
  }

  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role !== 'admin') {
      existing.role = 'admin';
      await existing.save();
      logger.info('existing account promoted to admin', { email });
    }
    return;
  }

  const passwordHash = await bcrypt.hash(env.adminPassword, SALT_ROUNDS);
  await User.create({ email, passwordHash, name: env.adminName, role: 'admin' });
  logger.info('admin account seeded', { email });
}
