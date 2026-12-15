'use strict';
// Path of Exile account. The app only works logged in:
// - logged out: only the login screen is shown (Steam through the desktop
//   window, or pasting the session in a regular browser);
// - logged in: the app is shown; the header button opens "Your account",
//   the only place with "Switch account" and "Log Out";
// - if the server says the session is gone (401), back to the login screen.
(() => {
  const dlg = $('#accountDlg');
  const btn = $('#accountBtn');
  const msg = $('#accountMsg');
  const desktop = window.poeDesktop;
  let current = { connected: false, account: null };

  $('#ssoBox').hidden = !desktop;
  $('#pasteBox').hidden = Boolean(desktop);
  $('#switchAccount').hidden = !desktop;

  const say = (cls, text) => { msg.className = cls; msg.textContent = text; };

  let toastTimer;
  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.hidden = false;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.classList.remove('show');
      setTimeout(() => (t.hidden = true), 250);
    }, 3500);
  }

  // The site's login lasts 30 days and has no refresh token: the only renewal
  // is logging in again. Warn a few days ahead so it doesn't end mid-search.
  const WARN_DAYS = 3;
  const DAY = 24 * 60 * 60 * 1000;

  function render() {
    const on = current.connected;
    $('#loginScreen').hidden = on;
    $('#app').hidden = !on;
    if (!on && dlg.open) dlg.close();
    btn.textContent = current.account || 'Your account';
    $('#acctName').textContent = current.account || 'Logged in';

    const exp = on && current.expiresAt ? new Date(current.expiresAt) : null;
    const date = exp ? exp.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
    $('#acctExpiry').textContent = exp
      ? `The site keeps you logged in until about ${date}${current.expiresEstimated ? ' (estimated)' : ''}. After that, log in again.`
      : '';
    const daysLeft = exp ? Math.ceil((exp - Date.now()) / DAY) : Infinity;
    const warn = $('#sessionWarn');
    warn.hidden = !(daysLeft <= WARN_DAYS);
    warn.textContent = daysLeft <= 1 ? 'Session ends today · Log in again' : `Session ends in ${daysLeft} days · Log in again`;

    // the page reruns the saved search once the app is visible
    document.body.dataset.session = on ? 'on' : 'off';
    document.dispatchEvent(new Event('session-changed'));
  }

  async function refresh() {
    try { current = await api('/api/session'); } catch { current = { connected: false, account: null }; }
    render();
  }

  async function loggedIn(account) {
    say('', '');
    await refresh(); // picks up the new session's expiry too
    toast(`Logged in as ${current.account || account || 'your account'}`);
  }

  btn.onclick = () => dlg.showModal();

  async function desktopLogin() {
    say('muted', 'Finish logging in on the pathofexile.com window…');
    $('#ssoLogin').disabled = true;
    try {
      const r = await desktop.login();
      if (r?.ok) loggedIn(r.account);
      else say('', ''); // login window closed: stay on the login screen, quietly
    } catch (err) {
      say('error', `Could not log in: ${err.message}`);
    } finally {
      $('#ssoLogin').disabled = false;
    }
  }

  $('#ssoLogin').onclick = desktopLogin;

  $('#sessConnect').onclick = async () => {
    say('muted', 'Checking with the site…');
    try {
      const s = await api('/api/session', { method: 'POST', body: { poesessid: $('#sessInput').value } });
      $('#sessInput').value = '';
      loggedIn(s.account);
    } catch (err) {
      say('error', err.message);
    }
  };
  $('#sessInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#sessConnect').click(); }
  });

  async function signOut() {
    if (desktop) await desktop.logout();
    else await api('/api/session', { method: 'DELETE' });
    current = { connected: false, account: null };
  }

  $('#sessDisconnect').onclick = async () => {
    await signOut();
    render();
  };

  // switch = log out (also from the site, in the app window) and log in again
  $('#switchAccount').onclick = async () => {
    await signOut();
    render();
    desktopLogin();
  };

  // renewing works the same way: logging in again while still logged in would
  // keep the old cookie, so log out first and then log in for a fresh 30 days
  $('#sessionWarn').onclick = async () => {
    await signOut();
    render();
    say('muted', 'Log in again to keep searching for another 30 days.');
    if (desktop) desktopLogin();
  };

  // the server refused a search because there is no session anymore
  document.addEventListener('login-required', () => {
    current = { connected: false, account: null };
    say('error', 'Your session ended. Log in again to keep searching.');
    render();
  });

  desktop?.onSessionChanged(refresh);
  refresh();
})();
