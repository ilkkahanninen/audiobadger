# Todo

## Fill silence with past songs

A setting: when the queue runs out, play random songs that were played earlier in the party.
When a guest adds a song while one of these filler songs is playing, stop the filler and play the
guest's song right away. If the new song is still downloading, it takes over once it's ready.

Things to work out:
- **Where:** it hooks into `PlaybackController.advance()` and `goIdle()` in
  `apps/server/src/playback/controller.ts`. Interrupting a filler needs a check when the queue
  changes.
- **Fairness:** filler plays must not count in `lastPlayedAtByUser()`, which is the tie-break
  for whose song goes next.
- **Playable files:** downloaded and uploaded files are deleted an hour after they play
  (`QueueService.cleanupFiles`). Either keep them while the setting is on, or only pick songs that
  can still play: a file still on disk, or a Spotify/TIDAL song played in the app.
- **Display:** the guest and party screen views should show that a song is a filler, not
  someone's pick.

## Show Wi-Fi details next to the join QR code

The host enters the Wi-Fi name and password in Settings, and they're shown next to the app's QR
code on the host page and the party screen. Guests' phones have to be on the same Wi-Fi to reach
the app.

Things to work out:
- **Wi-Fi QR code:** also show the standard Wi-Fi QR code (`WIFI:T:WPA;S:<name>;P:<password>;;`,
  with `\ ; , : "` escaped), so phones can join by scanning. The order is: scan the Wi-Fi code,
  then the app code. The server already makes QR codes (`/api/host/qr`, `/api/display/qr.svg`).
- **Settings:** the name, the password and the security type (WPA/WEP/none) in the shared
  `settingsSchema`. An empty name hides the block.
- **Privacy:** the party screen's data (`/ws/display`, `DisplayStateView`) is readable by anyone on
  the network. That's acceptable, since they're already on the Wi-Fi. Keep the password out of
  the guest view.

## Configurable guest port, default 80

Make the port guests use configurable, with 80 as the default. Guests then open
`http://192.168.x.x` with no `:8420`, which is shorter on the QR code and easier to type.

Things to work out:
- **Today:** `PORT` (default 8420) and `BADGER_PUBLIC_PORT` (dev only, where Vite serves the
  UI) in `apps/server/src/config.ts`. The guest URLs, QR codes and the host link are built from
  `publicPort`.
- **Where to set it:** in Settings (stored in the database), the environment variable, or both.
  Changing it in Settings means listening on the new port without a full restart. The host
  page has to move with it: redirect `/host` to the new address.
- **Port 80 on macOS:** check that a normal user can listen on port 80 on all interfaces. Recent
  macOS allows it without root, but verify. If 80 is taken or refused, fall back to 8420 and say
  so on the host page instead of failing to start.
- **Docs:** update the README (Running and the settings table) and the firewall note.
