# Todo

## Allow the party screen through the relay, without the Wi-Fi details

Today `/display` can't get any data through the relay: it's blocked both in the policy AudioBadger
sends the relay and in the server's own list of relayed routes. Open it to anyone who has logged in
to the relay, so a screen that isn't on the laptop's Wi-Fi can show the party.

- `relay/relay-client.ts`: let `/ws/display` and `/api/display/qr.svg` through the policy. Keep
  `/api/display/wifi-qr.svg` and the host paths blocked. AudioBadger sends the policy, so the relay
  itself shouldn't need an update.
- `http/routes.ts`: add the same two to `RELAYED_ROUTES`, and nothing else under `/api/display/`.
- `party.ts`, `index.ts`: remember which display sockets are relayed (as `guestSockets` does), and
  never put `wifi` in their state. It's already null while the relay is connected, but don't rely on
  that: the state could go out just as the relay disconnects. Leave out the laptop's own addresses
  (`joinUrl`, `joinUrls`) too, as they're no use over the Internet.
- A relayed `/ws/display?kiosk=1` must not count as the kiosk window AudioBadger opened.
- Tests: `routes.test.ts` and `relay.e2e.test.ts` now expect the party screen to be refused. Change
  them to expect the Wi-Fi QR code and host controls to be refused still, and test in
  `party.test.ts` that relayed state has no Wi-Fi details.
- README: "Party screen" and "Guests over the Internet" say it can't be reached through the relay.
