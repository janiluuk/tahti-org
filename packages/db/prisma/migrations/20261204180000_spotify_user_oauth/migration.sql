-- Spotify user OAuth for Listen widget "your playlists" (refreshable access token).
ALTER TABLE "core"."User" ADD COLUMN "spotifyAccessTokenEnc" TEXT;
ALTER TABLE "core"."User" ADD COLUMN "spotifyRefreshTokenEnc" TEXT;
ALTER TABLE "core"."User" ADD COLUMN "spotifyTokenExpiresAt" TIMESTAMP(3);
