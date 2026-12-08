/**
 * The page guests get while no AudioBadger is connected. The relay has no app of its own, so this
 * is the only page it carries. It checks again every 15 seconds; reloading keeps the `#key` of a
 * scanned QR code, so the login still happens once the party is on.
 */
export function offlinePage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>The party isn’t on</title>
<style>
  html { background: #000; color: #fff; font: 450 1rem/1.45 -apple-system, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 1.5rem; box-sizing: border-box;
    background: radial-gradient(ellipse 80% 40% at 50% 0%, rgb(51 255 238 / 0.08), transparent); }
  main { max-width: 24rem; text-align: center; }
  h1 { margin: 0 0 0.5rem; font-size: 1.75rem; line-height: 1.15; letter-spacing: -0.02em; }
  p { margin: 0; color: rgb(255 255 255 / 0.6); }
</style>
</head>
<body>
<main>
  <h1>The party isn’t on right now</h1>
  <p>The laptop running the party isn’t connected. This page opens the party when it is.</p>
</main>
<script>setTimeout(function () { location.reload(); }, 15000);</script>
</body>
</html>
`;
}
