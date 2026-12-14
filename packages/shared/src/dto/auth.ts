// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

import { z } from 'zod'
import { containsEmailAddress, DISPLAY_NAME_EMAIL_MESSAGE } from '../display-name.js'

// Applies to every flow that SETS a new password (register, reset, beta
// setup-password) — never to LoginSchema/TotpDisableSchema, which check an
// existing password and shouldn't reject a legitimately-created older one.
export const PasswordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128, 'Password too long')
  .regex(/[a-z]/, 'Password must include a lowercase letter')
  .regex(/[A-Z]/, 'Password must include an uppercase letter')
  .regex(/[0-9]/, 'Password must include a number')

export const RegisterSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: PasswordSchema,
  username: z
    .string()
    .min(2, 'Username must be at least 2 characters')
    .max(32, 'Username too long')
    .regex(/^[a-z0-9_-]+$/, 'Username may only contain lowercase letters, numbers, - and _'),
  displayName: z
    .string()
    .min(1, 'Display name is required')
    .max(64, 'Display name too long')
    .trim()
    .refine((value) => !containsEmailAddress(value), DISPLAY_NAME_EMAIL_MESSAGE),
  // Both optional and independently nullable — the signup form's single
  // "prefer not to say" toggle clears both together, but the API doesn't
  // require them to travel as a pair.
  gender: z.string().trim().max(40).nullable().optional(),
  countryCode: z.string().length(2).toUpperCase().nullable().optional(),
  hcaptchaToken: z.string().optional(),
  uiLocale: z.enum(['en', 'fi']).nullable().optional(),
})

export type RegisterInput = z.infer<typeof RegisterSchema>

/** `body` returns the refresh token in the JSON response (desktop keychain,
 * CLI). Browsers omit it and only get the HttpOnly refresh cookie. */
export const RefreshTokenDeliverySchema = z.enum(['cookie', 'body'])

export type RefreshTokenDelivery = z.infer<typeof RefreshTokenDeliverySchema>

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1, 'Password is required'),
  deviceLabel: z.string().trim().max(120).optional(),
  refreshTokenDelivery: RefreshTokenDeliverySchema.optional(),
})

export type LoginInput = z.infer<typeof LoginSchema>

export const LoginTotpSchema = z.object({
  challengeId: z.string().min(1, 'challengeId is required'),
  code: z.string().trim().min(1, 'code is required').max(32),
  deviceLabel: z.string().trim().max(120).optional(),
  refreshTokenDelivery: RefreshTokenDeliverySchema.optional(),
})

export type LoginTotpInput = z.infer<typeof LoginTotpSchema>

export const TotpConfirmSchema = z.object({
  code: z.string().trim().min(1, 'code is required').max(32),
})

export type TotpConfirmInput = z.infer<typeof TotpConfirmSchema>

export const TotpDisableSchema = z.object({
  password: z.string().min(1, 'password is required'),
})

export type TotpDisableInput = z.infer<typeof TotpDisableSchema>

export const VerifyEmailSchema = z.object({
  token: z.string().min(1),
})

export type VerifyEmailInput = z.infer<typeof VerifyEmailSchema>

export const ResendVerificationSchema = z.object({
  email: z.string().email('Invalid email address'),
  hcaptchaToken: z.string().optional(),
})

export type ResendVerificationInput = z.infer<typeof ResendVerificationSchema>

/** POST /api/me/password — change the password while signed in. */
export const ChangePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: PasswordSchema,
  })
  .refine((body) => body.currentPassword !== body.newPassword, {
    message: 'Choose a password different from the current one',
    path: ['newPassword'],
  })

export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>

/** POST /api/me/password/set — first password for an account created with Google/Facebook. */
export const SetPasswordSchema = z.object({ password: PasswordSchema })

export type SetPasswordInput = z.infer<typeof SetPasswordSchema>

/** POST /api/me/email — ask to move the account to another address. */
export const ChangeEmailSchema = z.object({
  newEmail: z.string().trim().toLowerCase().email('Invalid email address').max(254),
  password: z.string().min(1, 'Enter your password'),
})

export type ChangeEmailInput = z.infer<typeof ChangeEmailSchema>

/** POST /api/auth/email-change/confirm — the link from the new address. */
export const ConfirmEmailChangeSchema = z.object({ token: z.string().min(1) })

export const ForgotPasswordSchema = z.object({
  email: z.string().email('Invalid email address'),
  hcaptchaToken: z.string().optional(),
})

export type ForgotPasswordInput = z.infer<typeof ForgotPasswordSchema>

export const ResetPasswordQuerySchema = z.object({
  token: z.string().min(1),
})

export const ResetPasswordInfoSchema = z.object({
  email: z.string(),
  username: z.string(),
  displayName: z.string(),
})

export const ResetPasswordBodySchema = z.object({
  token: z.string().min(1),
  password: PasswordSchema,
})

export const ResetPasswordResponseSchema = z.object({
  ok: z.literal(true),
  user: z.object({
    id: z.string(),
    email: z.string(),
    username: z.string(),
    displayName: z.string(),
  }),
})

export const UsernameAvailabilityQuerySchema = z.object({
  username: z
    .string()
    .min(2, 'Username must be at least 2 characters')
    .max(32, 'Username too long')
    .regex(/^[a-z0-9_-]+$/, 'Username may only contain lowercase letters, numbers, - and _'),
})

export type UsernameAvailabilityQuery = z.infer<typeof UsernameAvailabilityQuerySchema>

export const UsernameAvailabilityResponseSchema = z.object({
  available: z.boolean(),
  /** Two alternative handles, only present when `available` is false. */
  suggestions: z.array(z.string()).optional(),
})

export type UsernameAvailabilityResponse = z.infer<typeof UsernameAvailabilityResponseSchema>

export const LogoutBodySchema = z.object({
  refreshToken: z.string().optional(),
})
