// NexSat Desktop - the account dialog: sign up, email verification, log in, forgot password, and the account panel.
// The access key is never typed or shown: after log in the app asks the NexSat server for the person's own key and
// keeps it encrypted in the main process. Passwords and codes go straight to the main process and are not kept here.
(function () {
  "use strict";
  const NX = window.NX;
  const D = window.nexsatDesktop || null;
  const $ = NX.$, esc = NX.esc;
  const LICENCES = "https://aibhoomi.rurtech.ai/nexsat/licences";
  const PW_HINT = "At least 8 characters, with an upper-case letter, a lower-case letter and a number.";
  const pwOk = (p) => p.length >= 8 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /[0-9]/.test(p);

  let lastEmail = "";

  const VIEWS = {
    signup: `<h3>Create your NexSat account</h3><p class="nx-muted">Free on the Explorer plan. Your access key is created for you after you verify your email.</p>
      <form data-f="signup">
        <div class="nx-acc-two"><label>Full name<input class="nx-input" name="name" required maxlength="120" autocomplete="name"></label>
          <label>Organisation (optional)<input class="nx-input" name="org" maxlength="160" autocomplete="organization"></label></div>
        <label>Work email<input class="nx-input" name="email" type="email" required maxlength="160" autocomplete="email" spellcheck="false"></label>
        <label>Password<input class="nx-input" name="pw" type="password" required minlength="8" autocomplete="new-password"></label>
        <div class="nx-muted">${PW_HINT}</div>
        <label class="nx-acc-chk"><input type="checkbox" name="terms"><span>I accept the <a href="#" data-ext="${LICENCES}">data licences and commercial use rules</a>.</span></label>
        <button class="nx-btn nx-primary nx-acc-go" type="submit">Create account</button>
      </form>`,
    verify: `<h3>Check your email</h3>
      <p>We sent a verification email to <b data-email></b>. Open the link in it to activate your account, then come back here and log in.</p>
      <button class="nx-btn nx-primary nx-acc-go" type="button" data-go="login">I have verified, log in</button>
      <form data-f="code" class="nx-acc-sep">
        <label>If the email has a 6-digit code instead of a link, enter it here
          <input class="nx-input" name="code" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="one-time-code" placeholder="6-digit code"></label>
        <button class="nx-btn" type="submit">Verify code</button>
      </form>
      <p class="nx-muted">No email after a few minutes? Check spam, or <a href="#" data-act="resend">send it again</a>.</p>`,
    login: `<h3>Welcome back</h3><p class="nx-muted">Log in with your NexSat account. The same email and password work on the NexSat web platform.</p>
      <form data-f="login">
        <label>Email<input class="nx-input" name="email" type="email" required autocomplete="username" spellcheck="false"></label>
        <label>Password<input class="nx-input" name="pw" type="password" required autocomplete="current-password"></label>
        <div style="text-align:right"><a href="#" data-go="forgot">Forgot password?</a></div>
        <button class="nx-btn nx-primary nx-acc-go" type="submit">Log in</button>
      </form>
      <details class="nx-acc-sep"><summary class="nx-muted">Advanced: paste an access key instead</summary>
        <p class="nx-muted">Only for a key given to you by an administrator. It allows search, tiles and downloads; the server tools need an account.</p>
        <form data-f="key"><input class="nx-input" name="key" type="password" autocomplete="off" spellcheck="false" placeholder="Access key">
          <button class="nx-btn" type="submit" style="margin-top:8px">Use this key</button></form>
      </details>`,
    forgot: `<h3>Reset your password</h3><p class="nx-muted">We will email you a code.</p>
      <form data-f="forgot">
        <label>Email<input class="nx-input" name="email" type="email" required autocomplete="username" spellcheck="false"></label>
        <button class="nx-btn nx-primary nx-acc-go" type="submit">Send code</button>
      </form>
      <form data-f="reset" class="nx-acc-sep" hidden>
        <label>Code from the email<input class="nx-input" name="code" required inputmode="numeric" autocomplete="one-time-code"></label>
        <label>New password<input class="nx-input" name="pw" type="password" required minlength="8" autocomplete="new-password"></label>
        <div class="nx-muted">${PW_HINT}</div>
        <button class="nx-btn nx-primary nx-acc-go" type="submit">Set new password</button>
      </form>`,
    newpw: `<h3>Set your password</h3><p class="nx-muted">You signed in with a temporary password. Choose your own to continue.</p>
      <form data-f="newpw">
        <label>New password<input class="nx-input" name="pw" type="password" required minlength="8" autocomplete="new-password"></label>
        <label>Repeat new password<input class="nx-input" name="pw2" type="password" required minlength="8" autocomplete="new-password"></label>
        <div class="nx-muted">${PW_HINT}</div>
        <button class="nx-btn nx-primary nx-acc-go" type="submit">Save and log in</button>
      </form>`,
  };

  // ------------------------------------------------------------------------------------------ signed out: the dialog
  function openDialog(first) {
    first = first || "login";
    const old = $("#nx-acc");
    if (old) old.remove();
    const m = NX.el(`<div class="nx-modal-back" id="nx-acc"><div class="nx-modal nx-acc" role="dialog" aria-modal="true" aria-label="NexSat account">
      <div class="nx-acc-tabs" role="tablist">
        <button data-go="signup" role="tab">Sign up</button><button data-go="login" role="tab">Log in</button><button data-go="forgot" role="tab">Forgot password</button>
        <button class="nx-acc-x" data-act="close" title="Close" aria-label="Close">&times;</button>
      </div>
      <div class="nx-modal-b"><div data-view></div><p class="nx-acc-msg" role="status" aria-live="polite"></p>
        <p class="nx-muted nx-acc-foot">Your password goes only to the NexSat sign-in service and is never stored on this PC.</p></div></div></div>`);
    const view = $("[data-view]", m), msg = $(".nx-acc-msg", m);
    const say = (t, ok) => { msg.textContent = t || ""; msg.className = "nx-acc-msg " + (t ? (ok ? "nx-acc-ok" : "nx-acc-err") : ""); };
    const close = () => m.remove();
    const busy = (f, on) => f.querySelectorAll("button").forEach((b) => { b.disabled = on; });

    function show(v, note, ok) {
      view.innerHTML = VIEWS[v];
      m.querySelectorAll(".nx-acc-tabs [data-go]").forEach((b) => { const on = b.dataset.go === v; b.classList.toggle("nx-on", on); b.setAttribute("aria-selected", on); });
      const e = $("[data-email]", view);
      if (e) e.textContent = lastEmail;
      const mail = $('input[name="email"]', view);
      if (mail && lastEmail) mail.value = lastEmail;
      say(note, ok);
      const focus = mail && mail.value ? $('input[type="password"]', view) || mail : $("input", view) || $("button", view);
      setTimeout(() => focus && focus.focus(), 30);
    }

    function done(r) {
      NX.renderAccount(r.status);
      close();
      NX.toast(r.note || "Signed in. Your access key was set up for you and the server tools are ready.", r.note ? "warn" : "ok", 7000);
      checkTerms();
    }

    const SUBMIT = {
      async signup(f) {
        const d = { name: f.name.value.trim(), email: f.email.value.trim(), org: f.org.value.trim(), password: f.pw.value, accepted: f.terms.checked };
        if (!pwOk(d.password)) return say(PW_HINT);
        if (!d.accepted) return say("Please accept the data licences and commercial use rules to create an account.");
        say("Creating your account...", true);
        const r = await D.account.signup(d);
        f.pw.value = "";
        if (!r.ok) return say(r.reason);
        lastEmail = d.email;
        if (r.confirmed) show("login", "Your account is ready. Log in to continue.", true); else show("verify");
      },
      async code(f) {
        const code = f.code.value.trim();
        if (!/^[0-9]{6}$/.test(code)) return say("Enter the 6-digit code from the email.");
        const r = await D.account.confirm(lastEmail, code);
        if (!r.ok) return say(r.reason);
        show("login", "Email verified. Log in to continue.", true);
      },
      async login(f) {
        const email = f.email.value.trim(), pass = f.pw.value;
        say("Signing in...", true);
        const r = await D.login(email, pass);
        f.pw.value = "";
        lastEmail = email;
        if (r.ok) return done(r);
        if (r.code === "UserNotConfirmedException") return show("verify", "Verify your email first: open the link we sent you, or send it again below.");
        if (r.code === "NewPasswordRequired") return show("newpw");
        if (r.code === "PasswordResetRequiredException") return show("forgot", r.reason);
        say(r.reason || "Sign-in was refused.");
      },
      async key(f) {
        const key = f.key.value.trim();
        if (!key) return say("Paste the access key.");
        say("Checking the key with NexSat...", true);
        const r = await D.setKey(key);
        f.key.value = "";
        if (!r.ok) return say(r.reason || "The key was not accepted.");
        NX.renderAccount(r.status);
        close();
        NX.toast(r.verified ? "Access key accepted. Log in with an account to use the server tools." : "Key saved but not yet checked. " + (r.reason || ""), r.verified ? "ok" : "warn", 7000);
      },
      async forgot(f) {
        lastEmail = f.email.value.trim();
        const r = await D.account.forgot(lastEmail);
        if (!r.ok && r.code !== "UserNotFoundException") return say(r.reason);
        $('[data-f="reset"]', view).hidden = false;
        say("If that email has an account, a code is on its way. Enter it below with your new password.", true);
        $('[data-f="reset"] input', view).focus();
      },
      async reset(f) {
        if (!pwOk(f.pw.value)) return say(PW_HINT);
        const r = await D.account.reset(lastEmail, f.code.value.trim(), f.pw.value);
        f.pw.value = "";
        if (!r.ok) return say(r.reason);
        show("login", "Password changed. Log in with the new password.", true);
      },
      async newpw(f) {
        if (f.pw.value !== f.pw2.value) return say("The two passwords are not the same.");
        if (!pwOk(f.pw.value)) return say(PW_HINT);
        const r = await D.account.newPassword(f.pw.value);
        f.pw.value = f.pw2.value = "";
        if (!r.ok) return say(r.reason);
        done(r);
      },
    };

    m.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, fn = SUBMIT[f.dataset.f];
      if (!fn) return;
      if (!D) return say("Only available in the desktop app.");
      busy(f, true);
      try { await fn(f); } catch (err) { say("Something went wrong. Please try again."); } finally { if (f.isConnected) busy(f, false); }
    });
    m.addEventListener("click", async (e) => {
      const t = e.target.closest("[data-go],[data-act]");
      if (!t) { if (e.target === m) close(); return; }
      if (t.dataset.go) { e.preventDefault(); return show(t.dataset.go); }
      e.preventDefault();
      if (t.dataset.act === "close") return close();
      if (t.dataset.act === "resend") {
        if (!lastEmail) return show("login", "Enter your email and password; if the account is not verified yet you can send the email again.");
        const r = D ? await D.account.resend(lastEmail) : { ok: false, reason: "Only available in the desktop app." };
        say(r.ok ? "A new email is on its way." : r.reason, r.ok);
      }
    });
    m.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    document.body.appendChild(m);
    show(first);
    return m;
  }

  // ------------------------------------------------------------------------------------------ signed in: the panel
  async function openPanel(st) {
    const u = st.user;
    const who = u ? `<p>Signed in as <b>${esc(u.name || u.email)}</b>${u.name ? ` (${esc(u.email)})` : ""}.</p>`
      : `<p>Using a pasted access key only. The server tools (outlines, agent, ships, gas) need an account: sign out, then sign up or log in.</p>`;
    const rows = st.signedIn
      ? `<div class="nx-acc-row"><span>Plan</span><b>${esc(st.plan || "not known yet")}</b></div>
         <div class="nx-acc-row"><span>Access key</span><b>${esc(st.masked)}</b><button class="nx-btn nx-small" data-copy type="button">Copy key</button></div>
         ${st.verified ? "" : "<p class='nx-warn'>The key has not been checked yet because NexSat was unavailable.</p>"}`
      : `<p class="nx-warn">NexSat has not sent your access key yet because it was unavailable. The app asks again on the next start.</p>`;
    const i = await NX.modal("NexSat account",
      `${who}${rows}
       <p class="nx-muted">Your access key was created by NexSat for your account${u ? " after your email was verified" : ""}. It is used automatically for every NexSat request; you only need Copy key to use it in other software. Treat it like a password. A copied key is cleared from the clipboard after one minute.</p>
       <p class="nx-muted">The sign-in and the key are stored encrypted for this Windows user. Your password is never stored, and nothing secret is written to logs.</p>`,
      [{ label: "Sign out" }, { label: "Close", primary: true }]);
    if (i === 0) { NX.renderAccount(await D.clearKey()); NX.toast("Signed out. The stored sign-in and key were removed from this PC."); }
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest && e.target.closest(".nx-modal [data-copy]");
    if (!b || !D) return;
    const r = await D.account.copyKey();
    NX.toast(r.ok ? "Access key copied. It is cleared from the clipboard in one minute." : r.reason, r.ok ? "ok" : "warn");
  });

  NX.accountDialog = async (view) => {
    const st = D ? await D.keyStatus() : { signedIn: false };
    if (st.signedIn || st.user) return openPanel(st);
    openDialog(view);
  };

  // ------------------------------------------------------------------------------------------ licence acceptance
  // The portal asks a signed-in person to accept the current data licence rules once per version; so does the app.
  let asked = "";
  async function checkTerms() {
    if (!D || !D.account) return;
    const st = await D.keyStatus();
    if (!st.user || asked === st.user.email) return;
    const t = await D.account.terms();
    if (!t || t.accepted) return; // null: the server could not say; ask again on the next sign-in
    asked = st.user.email;
    const i = await NX.modal("Data licences and commercial use",
      `<p>Before using NexSat with this account, please read and accept the
         <a href="#" data-ext="${LICENCES}">data licences and commercial use rules</a>${t.version ? ` (version ${esc(t.version)})` : ""}.</p>
       <p class="nx-muted">They say which satellite data may be used commercially and what credit each source needs. Satellite-derived values are estimates.</p>
       <p class="nx-acc-msg nx-acc-err" id="nx-terms-msg"></p>`,
      [{ label: "Sign out" }, {
        label: "I accept", primary: true, onClick: async (m) => {
          const r = await D.account.acceptTerms();
          if (!r.ok) { $("#nx-terms-msg", m).textContent = r.reason; return false; }
          return true;
        },
      }]);
    if (i === 1) return NX.toast("Thank you. Your acceptance was recorded.", "ok");
    asked = "";
    NX.renderAccount(await D.clearKey());
    NX.toast("Signed out. NexSat needs the licence rules accepted to use an account.", "warn", 7000);
  }
  NX.checkTerms = checkTerms;
  // Started with --signup-email=...: open Sign up with name, email and organisation filled in. The password is typed
  // by the person.
  if (D) setTimeout(async () => {
    const p = (await D.info()).prefill, st = await D.keyStatus();
    if (!p || st.user || st.signedIn) return;
    lastEmail = p.email;
    const m = openDialog("signup"), f = m.querySelector('[data-f="signup"]');
    f.name.value = p.name; f.email.value = p.email; f.org.value = p.org;
    setTimeout(() => f.pw.focus(), 60);
  }, 2500);
  if (D) {
    D.on("key:changed", () => checkTerms());
    setTimeout(checkTerms, 4000); // a sign-in restored at start
  }
})();
