-- Spotify user OAuth for Listen widget "your playlists" (refreshable access token).
ALTER TABLE "User" ADD COLUMN "spotifyAccessTokenEnc" TEXT;
ALTER TABLE "User" ADD COLUMN "spotifyRefreshTokenEnc" TEXT;
ALTER TABLE "User" ADD COLUMN "spotifyTokenExpiresAt" TIMESTAMP(3);
