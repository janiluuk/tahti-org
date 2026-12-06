# Notification track cover thumbnails (API)

**Status:** partial

Player inbox already shows `MediaArtwork` from optional `TahtiNotification.imageUrl`
(tahti-player 0.0.571). API field + populate paths merged in PR #1223
(`2616342`, 2026-12-06). Live deploy / inbox confirmation still open.

## Plan

- [x] Prisma `Notification.imageUrl String?` + migration
- [x] `NotificationSchema.imageUrl` nullable
- [x] `NOTIFICATION_SELECT` + GET map; `attachNotificationImages` fills legacy
      rows from `/t/:id`, `/r/:slug`, `/party/:id` when stored image is null
- [x] Create paths set `imageUrl` from `Sound.bannerUrl` / release `artworkUrl`
      (NEW_TRACK, NEW_LIKE, NEW_REPOST, TRACK_SHARED, PLAYLIST_TRACK_ADDED,
      NEW_RELEASE, listening-party, Selects / board-edit / streaming-copy /
      radio submission notices)
- [x] Unit tests (`@tahti/db` notifications + `notification-images`); OpenAPI
      export (gitignored) regenerated locally
- [x] PR #1223 merged to `main`
- [ ] Deploy (main → vimage GHA) + confirm a live NEW_LIKE / NEW_TRACK shows
      cover in the beta inbox

## Done when

A real NEW_TRACK / NEW_LIKE on tahti.live shows the track’s cover in the
inbox and toast.
