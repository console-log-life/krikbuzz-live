import bcrypt from 'bcryptjs';
import { User } from '../../src/models/user.js';
import { signToken } from '../../src/middleware/auth.js';
import type { Role } from '../../src/models/user.js';

export interface TestUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  token: string;
}

let counter = 0;

export async function makeUser(role: Role = 'fan', name?: string): Promise<TestUser> {
  counter += 1;
  const email = `${role}${counter}@example.com`;
  const user = await User.create({
    email,
    name: name ?? `${role === 'admin' ? 'Admin' : 'Fan'} ${counter}`,
    role,
    passwordHash: await bcrypt.hash('password123', 4),
  });
  return {
    id: String(user._id),
    email,
    name: user.name,
    role,
    token: signToken({ sub: String(user._id), email, name: user.name, role }),
  };
}

export const bearer = (token: string): string => `Bearer ${token}`;
