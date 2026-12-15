'use strict';
// Path of Exile account.
// - Logged out: the panel only shows how to log in (Steam via the desktop
//   window, or pasting the session in a regular browser).
// - On login: the panel closes by itself and a short success toast shows.
// - Logged in: the header button shows the account name; clicking it opens
//   "Your account", the only place with "Switch account" and "Log Out".
(() => {
  const dlg = $('#accountDlg');
  const btn = $('#accountBtn');
  const msg = $('#accountMsg');
  const desktop = window.poeDesktop;
  let current = { connected: false, account: null };

  $('#ssoBox').hidden = !desktop;
  $('#ssoMissing').hidden = Boolean(desktop);
  $('#accountHelp').open = !desktop;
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

  function render() {
    const on = current.connected;
    btn.classList.toggle('on', on);
    btn.textContent = on ? current.account || 'Logged in' : desktop ? 'Log in with Steam' : 'Log In';
    btn.title = on ? 'Your account' : 'Log in to Path of Exile';
    $('#accLoggedOut').hidden = on;
    $('#accLoggedIn').hidden = !on;
    $('#acctName').textContent = current.account || 'Logged in';
  }

  async function refresh() {
    try { current = await api('/api/session'); } catch {}
    render();
  }

  // logged in: close the panel and show a toast
  function loggedIn(account) {
    current = { connected: true, account };
    render();
    if (dlg.open) dlg.close();
    toast(`Logged in as ${account || 'your account'}`);
  }

  btn.onclick = () => {
    say('', '');
    render();
    dlg.showModal();
  };

  async function desktopLogin() {
    say('muted', 'Finish logging in on the pathofexile.com window…');
    $('#ssoLogin').disabled = true;
    try {
      const r = await desktop.login();
      if (r?.ok) loggedIn(r.account);
      else say('', ''); // login window closed: back to the initial state, quietly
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

  async function signOut() {
    if (desktop) await desktop.logout();
    else await api('/api/session', { method: 'DELETE' });
    current = { connected: false, account: null };
  }

  $('#sessDisconnect').onclick = async () => {
    await signOut();
    render();
    dlg.close();
    toast('Logged out');
  };

  // switch = log out (also from the site, in the app window) and log in again
  $('#switchAccount').onclick = async () => {
    await signOut();
    render();
    desktopLogin();
  };

  $('#sessInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#sessConnect').click(); }
  });

  desktop?.onSessionChanged(refresh);
  refresh();
})();
