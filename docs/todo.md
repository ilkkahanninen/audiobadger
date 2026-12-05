# Todo

## Play through Roon

Support Roon as a way to play songs. Badger Audio would control a Roon Core on the network and
play songs in a Roon zone the host picks, so the music comes out of the speakers Roon drives
instead of the laptop.

Things to work out:
- **API:** Roon's official extension API for Node.js (`node-roon-api` with its transport, browse
  and image services, from RoonLabs on GitHub). The host enables the extension once in Roon
  (Settings → Extensions), and its pairing state is kept in the data directory. Check how the
  packages are installed; they may not be published on npm.
- **Adapter:** a `RoonAdapter` implementing `PlayerAdapter`
  (`apps/server/src/playback/adapters/types.ts`), a new `PlayKind`, and a health check for the
  Music sources page (Core found, extension enabled, zone online). Add a setting to turn it on,
  like `spotifyEnabled` and `tidalEnabled`, and a zone picker.
- **Finding songs:** Roon plays from its library and the streaming services linked to it (TIDAL,
  Qobuz), not from links. A TIDAL or Spotify link would be looked up by title and artist with the
  browse API's search, and the match checked the way the Spotify adapter checks its track
  (`isWantedTrack`).
- **Which links:** decide whether Roon replaces the TIDAL desktop app for TIDAL links, or plays
  every link it can find a match for.
- **Files and YouTube:** uploads and yt-dlp downloads can't be handed to Roon directly, so they
  would play from the laptop through mpv while Roon songs play from the zone's speakers. Options:
  accept the two outputs, add the files to a Roon watched folder (slow to index, and it fills the
  library), or find another way to stream them to the zone. This decides how useful Roon is.
- **Ending songs:** Roon continues with Roon Radio when its queue runs out. Turn off auto radio,
  shuffle and repeat for the zone, and stop just before the end, like the Spotify adapter. The
  position and length come from the zone's change events and feed the `EndDetector`.
- **Volume:** while Roon is used, the host page's volume slider should control the zone's volume,
  not the Mac's.
- **Privacy:** plays show up in Roon's history and in the linked streaming accounts. Add a row to
  the README's "How each source plays" table.
