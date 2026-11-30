# Channel backdrop video renditions

**Status:** partial

User-uploaded channel backdrop videos are transcoded server-side into fixed renditions the web client derives from the original URL. Contract (key shapes) lives in `packages/shared/src/backdrop-video.ts`.

For an original video key `K` under `channel-backdrops/<username>/`:

- `K.h720.mp4` / `K.h1080.mp4`: H.264 high, level 4.1, yuv420p, max 30 fps, CRF 26 with maxrate 2.5 / 5 Mbit/s, faststart, no audio, first 120 s, height min(target, source). Both are always written.
- `K.poster.jpg`: one frame 0.5 s in (first frame when the clip is 1 s or shorter), height min(720, source).

## Done (uncommitted, branch `feat/backdrop-video-renditions`)

- [x] `@tahti/shared` key helpers + tests; `CHANNEL_BACKDROP_MAX_BYTES` (10 MB) shared by prepare and complete.
- [x] `POST /api/me/channel/video-background/complete`: video keys are HEAD-checked (missing → 400, over the cap → deleted + 413), rendition keys rejected, then `transcode-backdrop-video` is queued (jobId per key). Images unchanged.
- [x] Worker job `transcode-backdrop-video` (transcode lane): ffprobe validation (invalid input finishes without retry), both renditions + poster, `.h720.mp4` uploaded last as the "complete" marker.
- [x] `backdrop-video-backfill` sub-task of `media-daily-sweeps`: one listing, up to 5 per run, random order, skips uploads under an hour old.

## Left

- [ ] Ship (PR, HISTORY entry) and the paired tahti-player client change that reads the renditions.
- [ ] Renditions are not deleted when a backdrop original is replaced or removed (no cleanup exists for `channel-backdrops/` originals either).
