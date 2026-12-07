# Session IP and country on Devices

**Status:** partial

Unblocks player `session-ip-country-api.md` (web UI already shows the fields).

## Done

- `Session.ipAddress` / `countryCode` + migration
- `createSession` stores IP + `countryFromIp` from login, TOTP login, OAuth, setup-password, reset-password
- `GET /api/me/sessions` returns both; current session without a stored IP falls back to `request.ip`
- `AuthSessionListItemSchema` optional nullable fields
- Vitest coverage in `sessions.test.ts`

## Left

- Merge + deploy API
- Live sign-in on tahti.live shows country and IP under Devices
