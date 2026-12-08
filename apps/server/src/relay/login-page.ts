import { LOGIN_PATH } from '@badger/relay/protocol';

/**
 * The page guests get from the relay before they've typed the password. The relay passes nothing
 * on to the laptop until then, so the page is sent to the relay ahead of time, and it can't load
 * anything: styles and script are inline, and fonts are the phone's own.
 *
 * Opened from the party screen's QR code, the address carries a key (`#key=…`) that logs in
 * without typing. The page removes the key from the address either way, so it isn't left in the
 * phone's history to be shared.
 */
export function loginPageHtml(partyName: string): string {
  const name = escapeHtml(partyName);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#000000">
<title>${name}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html { background: #000; color: #fff; -webkit-text-size-adjust: 100%;
    font: 450 0.875rem/1.43 -apple-system, BlinkMacSystemFont, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  body { margin: 0; }
  main { min-height: 100dvh; max-width: 26rem; margin: 0 auto; padding: 16vh max(1rem, env(safe-area-inset-left)) 2rem;
    display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.75rem;
    background: radial-gradient(ellipse 80% 40% at 50% 0%, rgb(51 255 238 / 0.08), transparent); }
  h1 { margin: 1.25rem 0 0; font-size: 2.25rem; line-height: 1.1; font-weight: 700; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .lead { margin: 0; font-size: 1rem; color: rgb(255 255 255 / 0.6); }
  form { align-self: stretch; display: flex; flex-direction: column; gap: 0.75rem; margin-top: 2rem; text-align: left; }
  label { font-size: 0.8125rem; font-weight: 600; color: rgb(255 255 255 / 0.6); }
  input { width: 100%; min-height: 3.25rem; padding: 0 1rem; border: 0; border-radius: 8px; background: #242429; color: #fff;
    font: inherit; font-size: 1.25rem; letter-spacing: 0.12em; text-transform: uppercase; }
  input::placeholder { letter-spacing: normal; text-transform: none; color: #79777f; font-size: 1rem; }
  input:focus { outline: 2px solid #33ffee; outline-offset: 1px; }
  button { min-height: 3rem; padding: 0 1.25rem; border: 0; border-radius: 1000px; background: #fff; color: #101010;
    font: inherit; font-size: 1rem; font-weight: 700; cursor: pointer; }
  button:disabled { opacity: 0.4; cursor: default; }
  .error { margin: 0; color: #ff4242; font-size: 0.875rem; }
  .error:empty { display: none; }
  .hint { margin: 0.5rem 0 0; color: #79777f; font-size: 0.8125rem; text-align: center; }
</style>
</head>
<body>
<main>
  <h1>${name}</h1>
  <p class="lead">Type the password shown on the party screen to add songs and vote.</p>
  <form id="login" novalidate>
    <label for="password">Password</label>
    <input id="password" name="password" type="text" required autocomplete="off" autocapitalize="characters"
      autocorrect="off" spellcheck="false" enterkeyhint="go" maxlength="40" placeholder="Like ABCD">
    <p class="error" id="error" role="alert"></p>
    <button id="submit">Continue</button>
    <p class="hint">Or scan the QR code on the party screen.</p>
  </form>
</main>
<script>
(function () {
  var form = document.getElementById('login');
  var input = document.getElementById('password');
  var button = document.getElementById('submit');
  var error = document.getElementById('error');
  var match = /[#&]key=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (match) history.replaceState(null, '', location.pathname + location.search);

  function login(body) {
    button.disabled = true;
    error.textContent = '';
    return fetch('${LOGIN_PATH}', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body)
    }).then(function (res) {
      if (res.ok) { location.reload(); return; }
      return res.json().catch(function () { return {}; }).then(function (data) {
        error.textContent = data.error || 'That didn’t work. Try again.';
        button.disabled = false;
        input.focus();
      });
    }, function () {
      error.textContent = 'No connection. Check your Internet and try again.';
      button.disabled = false;
    });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!input.value.trim()) { error.textContent = 'Type the password first.'; input.focus(); return; }
    login({ password: input.value });
  });
  if (match) login({ key: match[1] });
  else input.focus();
})();
</script>
</body>
</html>
`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
