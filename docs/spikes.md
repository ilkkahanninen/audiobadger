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
