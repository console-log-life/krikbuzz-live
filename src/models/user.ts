import { Schema, model, type InferSchemaType } from 'mongoose';

export const ROLES = ['fan', 'admin'] as const;
export type Role = (typeof ROLES)[number];

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    passwordHash: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ROLES, default: 'fan', required: true },
  },
  { timestamps: true, collection: 'users' },
);

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: import('mongoose').Types.ObjectId };

export const User = model('User', userSchema);

/** The only shape of a user that ever leaves the API. Never includes the hash. */
export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export function toPublicUser(user: {
  _id: unknown;
  email: string;
  name: string;
  role: string;
}): PublicUser {
  return {
    id: String(user._id),
    email: user.email,
    name: user.name,
    role: user.role as Role,
  };
}
