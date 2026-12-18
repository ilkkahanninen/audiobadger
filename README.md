# AudioBadger

A party jukebox that runs on your laptop. Guests open a web page on their phones,
add songs and vote on what plays next. The music comes out of the laptop, or a Roon zone.

- **Adding songs:** guests can add
  - songs they search for: typing a song or artist instead of a link searches, with a tab for
    each place to search: Roon (while songs play through Roon), TIDAL (with a TIDAL developer
    app's keys, see [TIDAL search](#tidal-search)), YouTube and SoundCloud. The first available
    one is searched, and the phone remembers the tab picked last. Tapping a result adds it. A
    song that's already waiting is marked, and tapping it votes for it. Bandcamp can't be
    searched (it has no way for apps to), but Bandcamp links work.
  - links from Spotify, TIDAL, YouTube, SoundCloud, Bandcamp, or any other site
    [yt-dlp](https://github.com/yt-dlp/yt-dlp) supports. The add sheet opens with the keyboard up,
    so one more tap on the field offers Paste.
  - direct links to audio files
  - songs from an album or playlist: a link to one lists its songs, and the guest picks which to
    add, up to their limit. Each picked song is added like a link to it. The services list at
    most the first 100 songs of a Spotify playlist, 50 of a TIDAL playlist and 200 of others.
  - audio files uploaded from the phone
  - a song from "Played earlier" again: tapping it also lets guests copy its link or open it in a
    new tab. The song playing now has the same link menu, behind "⋯". An uploaded song can be
    added again while its file is kept. "Played earlier" shows the latest 5 songs, and
    the rest of the last 24 hours with "Show more". Older songs aren't listed, but can still play
    in quiet moments.
- **Next song:** the song with the most upvotes plays next.
  - On a tie, the song whose adder had a song play longest ago goes first. When nobody votes,
    this rotates fairly between guests.
  - A guest can't vote for their own songs.
- **Skipping:** the current song is skipped once enough guests vote to skip
  (by default half of the active guests, at least 2). Guests can skip their own song right away,
  and anyone can skip a song from earlier (see Quiet moments) right away.
- **Quiet moments:** optionally, when the queue runs out, songs that already played come back in
  random order. A song a guest adds takes over right away. When the app starts, they wait until a
  guest's song has played, or until the host presses Play.
- **Roon:** optionally, the music plays in a zone of the host's Roon system instead of on the
  laptop. See [Roon](#roon).
- **The laptop** is only for setup. It shows a QR code for guests and has playback controls,
  guest management and settings.
- **The party screen** shows the QR code, what's playing and what's next, full screen with no
  controls. Put it on a TV or on the laptop itself.
- **Wi-Fi:** enter the Wi-Fi name and password in Settings and they're shown, with a QR code that
  phones can join by scanning, next to the join code on the laptop and the party screen. Guests'
  phones have to be on the same network as the laptop.

## Requirements

- macOS (Spotify and TIDAL control use macOS features)
- Node.js 22 or newer
- Homebrew packages: `brew install mpv ffmpeg yt-dlp`
- Optional: the Spotify desktop app, logged in (a free account works, with ads)
- Optional: the TIDAL desktop app, logged in to an account with a subscription
- Optional: a free TIDAL developer app, for searching TIDAL
- Optional: a Roon Core on the same network

## Running

```sh
npm install
npm start        # builds the web UI and starts the server on port 8420
```

Open **http://127.0.0.1:8420/host** on the laptop. Guests scan the QR code shown there.
The first time it runs, macOS asks whether to allow incoming network connections. Allow them.

Guests use port 80, so their address has no port number (like `http://192.168.1.20`). Change it
in Settings. The host page stays on port 8420. If port 80 can't be opened, because another app
uses it, guests use port 8420 and the host page says why. AudioBadger keeps trying port 80 every
30 seconds. macOS lets normal users open port 80 only when listening on all addresses, which is
the default (`HOST=0.0.0.0`).

For development, run `npm run dev`. The server runs with auto-reload and the UI is served by Vite
on port 5173, so open http://127.0.0.1:5173/host. Run `npm test` for the unit and integration tests.

Settings (environment variables):

| Variable | Default | |
|---|---|---|
| `PORT` | `8420` | HTTP port of the host page (guests use the port in Settings, 80 by default) |
| `HOST` | `0.0.0.0` | Address to listen on |
| `BADGER_DATA_DIR` | `~/Library/Application Support/AudioBadger` | Database, downloads, uploads (moved from `BadgerAudio` on first start, from when the app was called Badger Audio) |
| `BADGER_MPV_AO` | none | e.g. `null` to silence playback while testing |

### Restarting and quitting

The music and the party screen don't stop when AudioBadger does. To restart it, for an update say,
press Ctrl-C and run `npm start` again. The song plays on meanwhile, and AudioBadger carries on with
it if it's back within 10 minutes. The party screen stays open, says "Reconnecting…", and reloads
itself if the web pages have changed.

- A song from TIDAL or Spotify plays on in its app. A song from a file plays on in mpv, which quits
  after it if AudioBadger isn't back by then.
- If the song ended meanwhile, AudioBadger stops its app, which may have gone on to the album's next
  song, and plays the next one in the queue.
- A song playing through Roon stops when AudioBadger starts again, and the next one plays.
- The host's pause carries on, and so do songs from earlier when the queue is empty.

To stop for the night, press **Pause** and **Close party screen** on the host page before quitting.

## Party screen

On the host page, press **Open party screen**. When a TV or another display is connected, pick it
first. The party screen opens in Google Chrome's kiosk mode (Chromium, Edge and Brave also work),
in its own private browser profile:

- It fills the screen. There's no address bar or tabs, and the pointer is hidden.
- Keys, right-click, zooming, text selection and going back are blocked on the page.
- If someone quits it or closes its window, it reopens within a few seconds. If it keeps closing
  (5 times in a minute), it stays closed and the host page says so.
- It stays open while AudioBadger restarts (see [Restarting and quitting](#restarting-and-quitting)).
- The Mac doesn't sleep or turn off the screen while the party screen is open.

To get back to the host page, press ⌘-Tab. Close the party screen with the button on the host page.

A web page can't block macOS shortcuts like ⌘-Tab or ⌘-Q, so someone at the keyboard can still
switch away. For a fully locked laptop, use a separate macOS user account with only the party
screen.

The party screen is also at `/display` on any device: open it in any browser and click to go full
screen. It shows only what guests can already see, plus the Wi-Fi details if you've entered them.
It fits TVs and tablets either way round. On smaller screens the cover shrinks so the whole title
still shows. On portrait tablets the cover sits beside the title.

When a song takes a while to start, the party screen says why under the song's progress bar, like
"Copying the song to Roon… 45%" or "Waiting for NAD to start playing". Guests' phones show the
same.

## Guests over the Internet

Normally guests must be on the laptop's Wi-Fi. With a relay, they can add songs and vote from
anywhere. The relay is a small server on the Internet. AudioBadger connects out to it, so nothing
on your network has to be opened, and guests open the relay's address instead of the laptop's.

The relay holds none of the app itself. AudioBadger sends it the pages, files and cover art, and
the relay keeps them only while AudioBadger is connected. So updating AudioBadger doesn't mean
updating the relay: that's needed only when the two can no longer understand each other, and the
host page says so. Uploads stream through the relay to the laptop.

**Guests' view.** The party screen shows the relay's address, its QR code and a short password
(4 letters is enough) instead of the Wi-Fi. Scanning the code logs in at once. Typing the address
asks for the password first. Nothing reaches the laptop before that. Host controls and the party
screen can't be reached through the relay at all. Guests on the Wi-Fi can still use the laptop's
own address.

**Guessing the password.** After 5 wrong tries from one address, it has to wait a minute, and each
further wrong try doubles the wait, up to an hour. After 20 wrong passwords from everyone within
10 minutes, the relay stops taking passwords for 10 minutes. The QR code, and guests who are
already in, keep working meanwhile. The host page shows how many wrong passwords were typed, with a
button to allow logins again. A new password logs out the guests who came over the Internet.

**Links from guests over the Internet.** yt-dlp would open any page it's given, and a page on your
network is one too: a link that leads there would make the laptop open it. So guests over the
Internet can add links only to sites yt-dlp has its own extractor for (YouTube, SoundCloud,
Bandcamp, Mixcloud and hundreds more), and yt-dlp runs without its generic extractor for them.
Links to audio files, Spotify, TIDAL and uploads work as usual. The add sheet names a site it knows
("Mixcloud link") as soon as a link is pasted.

The sites are listed in `packages/shared/src/supported-sites.ts`, made from yt-dlp's source by
`scripts/supported-sites.py` without its adult sites and the ones that redirect anywhere. To update
it for a newer yt-dlp:

```sh
git clone --depth 1 https://github.com/yt-dlp/yt-dlp /tmp/yt-dlp
python3 -I scripts/supported-sites.py /tmp/yt-dlp > packages/shared/src/supported-sites.ts
```

### Running a relay

The relay is in `apps/relay` and needs only Node 24 or Docker. Give it a secret key of at least 16
characters (`openssl rand -base64 24` makes one):

```sh
docker build -t audiobadger-relay apps/relay
docker run -p 8080:8080 -e RELAY_KEY=… audiobadger-relay
```

Run it on a platform that provides HTTPS and WebSockets, like Fly.io, Render or Railway. The relay
speaks plain HTTP behind the platform's proxy. For example, on Fly.io from `apps/relay`:

```sh
fly launch --no-deploy --internal-port 8080
fly secrets set RELAY_KEY=…
fly deploy --ha=false
```

In the `fly.toml` it makes, set `auto_stop_machines = 'off'` and `min_machines_running = 1` before
deploying, so the relay stays up while nobody is using it.

Settings, as environment variables:

| Variable | Default | |
|---|---|---|
| `RELAY_KEY` | (required) | The secret AudioBadger proves itself with. |
| `PORT` | 8080 | |
| `TRUST_PROXY_HOPS` | 1 | How many proxies in front of the relay add guests' addresses to `X-Forwarded-For`. Use 0 when nothing is in front of it. The guessing limits use these addresses. |
| `CACHE_MB` | 32 | Memory for the app's files and cover art. |

Things to check on the platform:

- Run exactly **one** instance, always on: no autoscaling, and no scaling to zero. AudioBadger
  connects to one instance, and guests on another wouldn't find the party.
- The proxy must pass WebSockets and keep idle ones open for at least 30 seconds.
- Uploads go through the proxy: its request size limit caps them (Cloudflare's is 100 MB on its
  free plan). The relay itself takes uploads up to **Largest upload** in Settings.
- Proxies that close a request when the first byte of the answer takes over 30 seconds (Heroku
  does) can cut off slow requests.

Then in AudioBadger's Settings, under **Guests over the Internet**, turn on **Use a relay**, and
enter the relay's address (like `party.example.com`), its key and a password for guests. Another
AudioBadger connecting with the same key takes the relay over. The first stays off until its
settings are saved again.

To try it on one machine, run `npm run dev:relay` and use `http://localhost:8787` as the address
(plain `http://` works only for addresses on this machine or the local network) and
`dev-relay-key-change-me` as the key. Guests over the relay always get the built app, also while
developing with `npm run dev` (Vite's dev server is never reachable through the relay), so run
`npm run build` first.

## How each source plays

| Link | Played by | Private? |
|---|---|---|
| YouTube, SoundCloud, other sites | yt-dlp downloads the audio and mpv plays it | Yes: no cookies or accounts are used |
| Direct file links, uploads | Downloaded/stored, then played with mpv | Yes: only a file without a cover has its artist and title searched on Deezer (see below) |
| TIDAL | The host's **TIDAL desktop app**, remote-controlled | No: TIDAL has no private mode |
| Spotify | The host's **Spotify desktop app**, remote-controlled | Only in a Spotify Private session |
| Any, while Roon is on | **Roon**, in the chosen zone (see below) | No: plays appear in Roon's history and the linked TIDAL or Qobuz account's |
| A song found by searching Roon | **Roon**; from YouTube if Roon is off by its turn | As above |
| A song found by searching TIDAL | Like a pasted TIDAL link | As above |

SoundCloud lets only its subscribers play some songs in full, many major-label releases among
them. Without an account, only a 30-second preview of these can be played, so they can't be added:
search leaves them out, and a link to one is refused.

### Covers of uploads and file links

A song uploaded or added by a file link shows the cover in its file. Most party uploads have none,
so AudioBadger looks for one while the song is "Getting it ready…":

1. If the file names an artist (in its tags, or "Artist - Title" in its file name), the artist and
   title are searched on [Deezer](https://www.deezer.com), which needs no account or key. When the
   same song by the same artist is found, its release's cover is used.
2. Otherwise AudioBadger draws a cover from the song itself with ffmpeg: its spectrum over the whole
   song, mirrored so the bass meets in the middle, in colors picked for the song. It takes about a
   second for a 3-minute song and 20 seconds for an hour-long set.

### Volume and loudness

Set the volume with the Mac's volume keys or the sound system's controls. AudioBadger keeps the
songs about as loud as one another, whichever player plays them:

- **Downloaded songs and uploads** are measured with ffmpeg (EBU R128 loudness and true peak) as
  they're added, and mpv turns each one up or down to −14 LUFS. That's the level Spotify's and
  TIDAL's loudness normalization play at. A quiet song is turned up only as far as its peaks allow,
  so it doesn't clip. A song added before AudioBadger did this is measured when it next plays: the
  host page says "Evening out its loudness…" for the second or so that takes.
- **Spotify and TIDAL** play at their own full volume. AudioBadger turns each one up to full when it
  starts a song in it, and takes TIDAL off mute. Keep their loudness normalization on, as it is by
  default: in Spotify, Settings → Normalize volume, with the volume level at **Normal**; in TIDAL,
  its loudness normalization setting.
- **Roon** plays at the zone's own volume, and AudioBadger doesn't change it. Turn on Roon's volume
  leveling for the zone to even out its songs.

### Spotify

1. Install the Spotify desktop app and log in. Free accounts work, but Spotify plays ads between
   songs. While an ad plays, the host page says so and the song starts after it. Premium has no ads.
2. The first time AudioBadger controls Spotify, macOS asks whether the app running it (e.g.
   Terminal) may control Spotify. Allow it. To get the question out of the way before the party,
   open Spotify while AudioBadger is running. If you said no, allow it in System Settings →
   Privacy & Security → Automation.
3. To keep party songs out of the account's listening history and recommendations, start a
   **Private session** in Spotify (profile picture → Private session).

If Spotify isn't running, AudioBadger starts it in the background when a Spotify song is up.
It controls Spotify through the app's scripting interface (`spotify-script.ts`), not its UI,
so app updates are unlikely to break it. Spotify continues with the rest of the album after a song,
so AudioBadger pauses it just before the end. It also turns Spotify's volume up to full before each
song (see [Volume and loudness](#volume-and-loudness)). When Spotify can't play a song, it's played
from YouTube instead (this can be turned off in Settings).

Spotify comes to the front when it starts a song, which would slide the party screen away.
AudioBadger gives the front straight back to the app that had it, so the party screen may only
flicker as a Spotify song starts. With two screens, keep Spotify's window on the screen that
doesn't show the party screen.

### TIDAL

1. On the host page, open **Music sources** and press **Connect TIDAL**. This restarts the TIDAL app
   with remote control enabled (`--remote-debugging-port=9223`, reachable only from the laptop itself).
2. In TIDAL's settings, turn **Autoplay** off. AudioBadger also pauses TIDAL at the end of each
   track, so nothing extra plays, but the last fraction of a second may get cut.

Before each song, AudioBadger turns TIDAL's volume up to full with the volume slider in TIDAL's
player bar, so the slider shows for a moment.

AudioBadger drives TIDAL through its UI, so a TIDAL app update can break it. Everything that
depends on TIDAL's markup is in `apps/server/src/playback/adapters/tidal-selectors.ts`. When
TIDAL can't play a track, it's played from YouTube instead (this can be turned off in Settings).

So that a broken TIDAL shows before the party rather than during it, AudioBadger checks TIDAL
when it connects, when its version changes, and when you press **Check again** under **Music
sources**. It opens the album page of the song in TIDAL's player, as starting a song does, and
checks that it finds the song there and can read which song plays, its length, how far it has
played and the play button. Nothing plays. With [TIDAL search](#tidal-search) set up, it also
checks the length against TIDAL's catalog, which catches a length read wrong, as when songs
ended early. If something fails, TIDAL shows **Needs attention** with what AudioBadger can't do,
and TIDAL links added meanwhile play from YouTube. Without a song in TIDAL's player there's less
to check: play any song in TIDAL, then press **Check again**.

### TIDAL search

Guests can search TIDAL's catalog with the keys of a TIDAL developer app. It's free, and nobody
logs in with it. You don't need the TIDAL app or Roon for searching, only to play the songs.

1. Log in at [developer.tidal.com](https://developer.tidal.com/dashboard) with a TIDAL account and
   create an app. Any name works.
2. Copy its **Client ID** and **Client secret** into Settings → TIDAL search, and save.
3. Optionally, set the **country** whose catalog is searched (like `FI`). Without one, the Mac's
   region is used. The TIDAL search card under Music sources shows which country is used, or what
   went wrong.

A song found this way is added like a pasted TIDAL link: it plays through Roon, in the TIDAL app,
or from YouTube. The keys are kept in the database and shown only on the host page.

### Roon

1. In Settings, turn on **Play through Roon** and save. AudioBadger looks for the Roon Core on the
   network.
2. In Roon, open Settings → Extensions and press **Enable** next to AudioBadger. This is needed
   once; the pairing is kept in the data directory (`roon.json`).
3. Back in Settings, pick the zone to play in.
4. Optionally, set **Roon's folder on this Mac**: a folder Roon watches, shared from the Roon Core's
   computer and mounted on the Mac (like `/Volumes/Music`).

While Roon is on, every song plays in the zone:

- **Spotify and TIDAL links** play the same recording from Roon: its library, or a service linked to
  Roon, like TIDAL or Qobuz. The match is by title and artist, checked when the song is added.
  Roon's search sometimes answers before its TIDAL results are in, so a song it doesn't find waits
  ("Getting it ready…") while it's searched for again a few times, for about 10 seconds. Only then
  is it played from YouTube instead (if that's on in Settings). The server's log lists what Roon
  returned for songs it didn't find.
- **Songs found by searching Roon** (the Roon tab, while Roon is on) play through Roon. Roon's
  search gives no link or id, so a song is found again by its title and artist when it's added
  and when it plays. If Roon is off by then, or doesn't find it, it's played from YouTube instead
  (if that's on in Settings). Roon doesn't say how long its songs are, so the longest-song limit
  doesn't apply to them.
- **Uploads and YouTube songs** are copied into an "AudioBadger" folder in Roon's folder as soon as
  they're queued, with clean tags, on one album called "AudioBadger". Roon adds them to its library
  within seconds. They stay there, and a song added again at a later party is reused. Without
  Roon's folder, these songs play on the laptop. A song that's to play at once, like the first song
  of the night, waits for its copy. A long one, like an hour-long DJ set, can take a few minutes
  over Wi-Fi (an hour of YouTube audio is about 130 MB), and the party screen and guests' phones
  show how far along the copy is.
- AudioBadger uses "Play Now", which replaces the zone's queue, and turns off Roon Radio and repeat
  for the zone while it plays. They're turned back on when Roon is turned off, another zone is
  picked, or AudioBadger quits.
- AudioBadger leaves the zone's volume alone: set it in Roon or on the sound system. Uploads and
  YouTube songs that play through Roon are evened out by Roon's volume leveling, not AudioBadger's.
- If Roon or the zone goes away, songs play the usual way on the laptop.

A device waking from standby can take 20 seconds to start the first song. The host page, the party
screen and guests' phones say so meanwhile. AudioBadger uses Roon's official extension API
([node-roon-api](https://github.com/RoonLabs/node-roon-api)). It finds songs through Roon's search
menus by their English names (Library, Search, Tracks); it has only been tried with Roon in English.

### Why guests can't connect their own accounts

The original plan let guests connect their own Spotify and TIDAL accounts from their phones. That
was dropped:

- Spotify developer apps are limited to 5 users, each one added by hand, and a phone login needs
  an HTTPS address the laptop doesn't have.
- TIDAL's official API only lets third-party apps play 30-second previews.

Instead, the host's own logged-in desktop apps play the music. See `docs/spikes.md`.

## Project layout

```
packages/shared   Types, the link parser and yt-dlp's sites, used by both server and UI
apps/server       Fastify server: queue, voting, playback adapters (mpv, Spotify, TIDAL, Roon), yt-dlp
apps/web          Svelte UI: guest view (/), host view (/host), party screen (/display)
apps/relay        Relay for guests over the Internet: runs on its own, on a server
scripts           supported-sites.py, which lists the sites yt-dlp knows (see above)
docs/spikes.md    Findings from the playback experiments
```

Core logic with tests:
- `queue/selector.ts`: next-song rule and predicted order
- `queue/skip.ts`: skip threshold
- `playback/end-detector.ts`: track-end detection for remote-controlled apps
- `playback/controller.ts`: playback state machine
- `roon/match.ts`: finding the same recording in Roon's search results

## Notes

- This is meant for private parties. The streaming services only allow personal, non-commercial use.
  Downloading from YouTube is against YouTube's terms, and automating the TIDAL app goes against
  TIDAL's guidelines. Only the host's own accounts are involved.
- Downloaded and uploaded files are deleted an hour after they've played. Copies added to Roon's
  library stay there.
- **Erase history** in Settings forgets the songs that played, were skipped or failed, as if the
  party just started, and deletes their files. Songs playing or waiting stay.
- Guests are identified by a nickname and a cookie on their phone. Guests can change their name by
  tapping it at the top of the page. The host can rename, ban, or make guests co-hosts, who can
  skip and remove any song, and remove songs from the history.

## License

[MIT](LICENSE)
