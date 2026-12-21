import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../util/async.js';
import { login, signup } from '../services/authService.js';
import { requireAuth } from '../middleware/auth.js';

export const authRouter: Router = Router();

const signupSchema = z.object({
  email: z.string().trim().email('A valid email is required.'),
  password: z
    .string()
    .min(10, 'Password must be at least 10 characters.')
    .max(128)
    .refine((value) => /[A-Za-z]/.test(value) && /[0-9]/.test(value), {
      message: 'Password must contain at least one letter and one number.',
    })
    .refine((value) => new Set(value).size > 3, {
      message: 'Password is too repetitive.',
    }),
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(60),
});

const loginSchema = z.object({
  email: z.string().trim().email('A valid email is required.'),
  password: z.string().min(1, 'Password is required.'),
});

authRouter.post(
  '/auth/signup',
  asyncHandler(async (req, res) => {
    const body = signupSchema.parse(req.body);
    const result = await signup(body);
    res.status(201).json(result);
  }),
);

authRouter.post(
  '/auth/login',
  asyncHandler(async (req, res) => {
    const body = loginSchema.parse(req.body);
    const result = await login(body);
    res.json(result);
  }),
);

authRouter.get(
  '/auth/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ user: req.user });
  }),
);
