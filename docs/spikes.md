# Spike findings (2026-12-04, macOS 27.2.1, Node 22.17.1)

## yt-dlp (2026.11.23, Homebrew)
- `yt-dlp -J --no-playlist --js-runtimes node:<node path> <url>` resolves metadata.
  YouTube took about 4 s and SoundCloud about 1.4 s. Useful fields are `title`,
  `artist ?? uploader`, `track`, `duration` (seconds, float), `is_live` and `thumbnail`.
- `-f "bestaudio/best" -o "<dir>/<id>.%(ext)s" --print after_move:filepath` downloads the
  audio and prints the final path. YouTube gave webm/opus, SoundCloud gives HLS AAC (m4a).
- With `--js-runtimes RUNTIME[:PATH]`, Node 22 worked without Deno.

## mpv
- v0.42.0 installed with Homebrew.
- `volume-gain` (dB, −96 to 12 by default) turns the next file up or down on top of `--volume=100`;
  set it with `set_property` before `loadfile`.

## ffmpeg loudness (9.1, 2026-12-18)
- `-af ebur128=peak=true:framelog=quiet -f null -` prints a summary on stderr with `I: -6.9 LUFS`
  and `Peak: 1.6 dBFS` (true peak). About 165× real time: 1.3 s for a 3.6-minute song.
  `peak=sample` is quicker (0.47 s), but its peaks miss inter-sample overs.
- `loudnorm`'s first pass measures the same, but is about 5× slower (7.2 s for that song).
- Silence measures `I: -70.0 LUFS` and `Peak: -inf dBFS`.
- YouTube downloads at a party ran up to −6.9 LUFS, about 7 dB louder than Spotify's and TIDAL's
  −14 LUFS.

## Covers for uploads (2026-12-18)
- Deezer's search needs no key: `GET https://api.deezer.com/search?q=…&limit=10` gives `data[]`
  with `title` (with extras like "(Radio Edit)"), `artist.name`, `duration` (seconds) and
  `album.cover_xl` (1000×1000 JPEG on cdn-images.dzcdn.net). Errors, like going over its quota
  (50 requests in 5 s), come as `{"error": {...}}` with status 200. Answers in 0.1–0.3 s.
- Its field search `artist:"Darude" track:"Sandstorm"` finds nothing, though "Darude Sandstorm"
  finds the song first; `artist:"Daft Punk"` works. A plain query, checked by artist and title, is
  the safer choice.
- ffmpeg 9.1 from Homebrew has `showspectrumpic` but no `drawtext` (no FreeType), so no text.
  `showspectrumpic` writes the audio to the image file too unless it's used in `-filter_complex`
  with only its output mapped. Its `stop=16000` makes it 4× slower; resampling to mono 32 kHz
  first gives the same 16 kHz top and is quicker (0.9 s for 3.6 minutes, 19.5 s for 67 minutes).
  At the default `drange=120` nearly everything is in full color; 60 dB leaves quiet parts dark.
  Palettes that look good as covers: plasma, cool, magma, fiery, intensity.

## TIDAL desktop (2.48.0, Electron 43.8.3)
- `osascript -e 'quit app "TIDAL"'`, then `open -a TIDAL --args --remote-debugging-port=9223`.
  After that, `http://127.0.0.1:9223/json/list` shows the page `https://desktop.tidal.com/`.
- `playwright-core` `chromium.connectOverCDP('http://127.0.0.1:9223')` works.
- Navigation: `history.pushState({}, '', '/track/ID'); dispatchEvent(new PopStateEvent('popstate'))`
  redirects to `/album/<albumId>/track/<ID>`.
- Start playback by **double-clicking** `[data-test="tracklist-row"][data-track-id="<ID>"]`.
  The row has no play button, even on hover. Playback starts within about 0.6 s. TIDAL then
  continues with the rest of the album, so the end detector has to pause it.
- State comes from the footer:
  - `[data-test="footer-player"]` has the attribute `data-test-playback-state`, either
    `PLAYING` or `NOT_PLAYING`.
  - `[data-test="track-info"]` has the attribute `data-track--content-id`, the track id.
  - `[data-test="current-time"]` and `[data-test="duration"]` contain text like `m:ss`,
    so the resolution is 1 s.
  - `[data-test="footer-track-title"]` and `[data-test="footer-artist-name"]` hold title and artist.
- Controls: `[data-test="pause"]` while playing, `[data-test="play"]` while paused.
- `window.nativeInterface.playback` exists (`sendPlayerCommand`, ...). It's unused, but could
  replace DOM clicks later.

### TIDAL 2.49.0 (2026-12-17)
- `/track/ID` lands on the album page, whose track list rows have their own
  `[data-test="duration"]`, so state must be read inside `[data-test="footer-player"]`. The
  footer's `[data-test="progress-bar"]` (`role="slider"`) has `aria-valuenow`/`aria-valuemax` in
  milliseconds, updated about once a second.
- Volume: `[data-test="volume"]` in the footer is a `role="switch"`, `aria-checked="false"` while
  muted, and clicking it toggles mute. Hovering it mounts an `<input type="range" min=0 max=100>`
  in the footer, labelled "Volume" in the app's language. Focusing it and pressing End sets 100
  (under 100 ms); moving the pointer away hides it within half a second.
- TIDAL keeps the volume in IndexedDB `localforage`/`keyvaluepairs`, as
  `_TIDAL_<userId>volumeSettings` `{"mute":false,"volume":100,"volumeUnmute":73}`, and its other
  settings (like `audioNormalization: "ALBUM"`, `autoPlay`) in `_TIDAL_<userId>settings`.
  `window.nativeInterface.userSettings` holds only the app shell's settings.

## Spotify desktop (1.3.12.2781, free account, 2026-12-05)
- The app has a scripting dictionary (`sdef /Applications/Spotify.app`): `play track "spotify:track:ID"`,
  `play`, `pause`, `player state` (`stopped`/`playing`/`paused`), `player position` (seconds,
  float), and `current track` with `id` (a URI), `name`, `artist` and `duration`. `duration` is in
  **milliseconds**, although the dictionary says seconds.
- `play track` works on a free account and playback starts in about 1 s.
- Use JXA (`osascript -l JavaScript`), not AppleScript:
  - Compiling an AppleScript that uses an app's terms launches the app, so
    `if application "Spotify" is running` can't stop it from starting. JXA's
    `Application('Spotify').running()` doesn't launch it.
  - AppleScript turns reals into text with the locale's decimal comma (`4,2259…`), but JXA
    returns JSON.
  - One call takes about 0.2 s.
- Arguments after `osascript -l JavaScript -e SCRIPT` reach `function run(argv)`, so URIs never
  have to be spliced into script text.
- After a track ends, Spotify plays the next track on its album. The position stops advancing
  about 1 s before `duration`, then the next track starts. Pausing when within 1 s of the end
  doesn't audibly cut the song.
- After `pause`/`play`, `player state` keeps reporting the old state for about 200 ms.
- Ads (free accounts) are said to show up as a `current track` with a `spotify:ad:` id. This
  wasn't observed in testing.
- Private session can't be read or changed through scripting. The menu bar route needs
  Accessibility permission.
- `open -g -a /Applications/Spotify.app` starts it in the background. `play track` works right
  after it accepts commands.
- `sound volume` (JXA `app.soundVolume()`, writable, 0–100) is Spotify's own volume, read back
  exactly after setting it (1.3.12, 2026-12-17). The prefs file's `app.player.volume` lags behind it.
  Loudness normalization isn't in the prefs file while it's at its default (on, Normal: −14 LUFS).

### Spotify and the front app (1.3.12, macOS 27.2, 2026-12-18)
- `play track` brings Spotify to the front, even when it's running in the background: about
  140 ms after the command and again about 580 ms after. Reading its state, `pause`, `play`
  (resume) and setting `sound volume` don't.
- Over a full-screen Chrome `--kiosk` window, Spotify coming to the front slides the kiosk's space
  away for Spotify's window.
- From `osascript`, `NSRunningApplication.runningApplicationWithProcessIdentifier(pid)
  .activateWithOptions(0)` gives the front back to the app that had it, kiosk included. It has to
  be done each time Spotify takes the front.
- In a JXA script, `NSWorkspace.sharedWorkspace.frontmostApplication` stays as it was when the
  script started unless the run loop runs
  (`$.NSRunLoop.currentRunLoop.runUntilDate(...)`).
- JXA calls an Objective-C method without arguments by reading it (`app.hide`, not `app.hide()`).
- `lsappinfo front`, then `lsappinfo info -only pid <ASN>`, gives the front app's pid from the shell.

## Search APIs (2026-12-06)

Guests' search covers YouTube and SoundCloud (yt-dlp), Roon and TIDAL. What was tried:

- **TIDAL, through the desktop app's login:** not possible. The app keeps its session in an
  encrypted store, and its web pages are rendered in the browser. tidal.com's search pages answer
  403 to scripts.
- **TIDAL's official API** (v2, `openapi.tidal.com`) allows searching with a developer app's
  client ID and secret (the client credentials flow: no user login). The OpenAPI spec is
  `packages/api/bin/tidal-api-oas.json` in `tidal-music/tidal-sdk-web`.
  - Token: `POST https://auth.tidal.com/v1/oauth2/token` with `grant_type=client_credentials`
    and HTTP Basic auth.
  - Search: `GET /v2/searchResults?filter[query]=…&countryCode=XX&include=tracks`. The answer
    is JSON:API: `data` holds one `searchResults` resource, whose `tracks` relationship lists the
    first 20 track ids in order, and `included` holds the tracks, in no particular order. Their
    `title`, `version` and `duration` (ISO 8601, like `PT4M8S`) are there, but not the artists or
    covers. `/v2/searchResults/{id}/relationships/tracks` takes the `searchResults` id (an opaque
    string, not the query) and is for the next pages.
  - Artists and albums: `GET /v2/tracks?filter[id]=…&include=artists,albums`, then covers:
    `GET /v2/albums?filter[id]=…&include=coverArt`. Each takes at most 20 ids, repeated as
    separate `filter[id]` parameters. Covers come in several sizes, each with its width in `meta`.
  - Playback isn't allowed this way, so found songs play like pasted TIDAL links.
- **SoundCloud:** yt-dlp searches it (`scsearchN:…`, like `ytsearchN:…`) in about 1 s. Entries
  have `id`, `webpage_url`, `title`, `uploader`, `duration` and `thumbnails` (`t300x300` among
  them), but no formats. Songs only SoundCloud's subscribers can play in full are listed with
  `duration` exactly `30.0`, the preview's length; real uploads' lengths have milliseconds. A link
  to one has only `…_preview` formats, so yt-dlp would download the 30-second preview. Search
  leaves these out, asking for twice as many results to make up for them.
- **Bandcamp:** left out. There's no search API, yt-dlp can't search it, and bandcamp.com/search
  answers scripts with a JavaScript "Client Challenge" page. Links still work.
- **Spotify's Web API:** left out. Since February 2026 a developer app needs its owner to have
  Premium, client-credentials access is being phased out, and search returns at most 10 results.
- **Roon:** the browse API already used for playback searches the library and linked services
  (`search` hierarchy, the "Tracks" list). Results have only a title, a subtitle (the artists) and
  an `image_key`: no id, link or length. So a Roon song is added by its title and artist, and
  searched for again when it's added and when it plays. Artwork comes from the image service
  (`node-roon-api-image`), registered as optional so a Core without it still pairs.
