# Internet radio now-playing: Yle + Nelonen Media parsers

Status: partial

## Shipped on this branch (`feat/radio-now-playing-parsers`)

Parsers live in `packages/shared/src/internet-radio-now-playing.ts` (shared by
the API route and the worker sync); tests in
`apps/worker/src/lib/internet-radio-now-playing.test.ts`.

- **Radio Rock** (`radiorock.fi`) and **Suomipop** (`supla.fi/suomipop`) —
  the Supla Next.js page server-renders the station's `radio_overview`
  (`schedule` + `playlist`) in its `self.__next_f.push` payload. Show = the
  schedule slot covering now, song = newest playlist entry ("Artist - Title"
  shown as "Artist — Title", like Radio Helsinki). The component API
  (`component-api.nm-services.nelonenmedia.fi/.../3012`, `role=Non_Logged_In_User`)
  returns empty lists when called directly, so the page is the source.
- **YleX** — Areena's own "Nyt soi" feed
  `areena.api.yle.fi/v1/songs/current.json?serviceId=ylex`. Yle requires an
  app_id/app_key: set `YLE_AREENA_APP_ID` and `YLE_AREENA_APP_KEY` on both the
  API and the worker. Unset means YleX shows nothing (no request is made).
  The feed has no `data` between songs (talk, night), which is a normal null.
  Seed `programmingUrl` moved to the live Areena page
  (`/podcastit/ohjelmat/57-JAprnp7W2`); the old `/audio/ohjelmat/yle-x` 404s.

## Left

- A human registers a Yle developer key (or decides the Areena frontend key may
  be used) and sets the two env vars in prod. Without that YleX stays blank.
- Both sites are scraped from undocumented payloads; watch for markup changes
  (`NOW_PLAYING_DISABLED_HOSTS` is the kill switch, e.g. `supla.fi/suomipop`).
