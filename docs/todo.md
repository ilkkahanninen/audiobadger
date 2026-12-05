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
