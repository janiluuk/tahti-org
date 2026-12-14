// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Tahti ry <https://tahti.live>

/** proxy-addr names for the hops the API trusts to report the client in
 * X-Forwarded-For: our own proxies, which all sit on loopback, link-local,
 * or private (RFC 1918 / fc00::/7) addresses. */
export const TRUSTED_PROXY_ADDRESSES = 'loopback,linklocal,uniquelocal'
