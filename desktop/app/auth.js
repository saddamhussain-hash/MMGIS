// NexSat account sign-in for the desktop app: the same Amazon Cognito user pool the NexSat web platform uses
// (public client id, no secret). The password goes from the sign-in dialog to Cognito over https and nowhere else;
// it is never stored or logged. Only the refresh token is kept, encrypted for the Windows user (DPAPI).
"use strict";

const https = require("https");
const fs = require("fs");
const { safeStorage } = require("electron");
const log = require("./log");

const REGION = "us-east-1";
const CLIENT = "la5f7c9vk5th9q8hm8lj8attg"; // public by design, as in the web platform's assets/auth.js

const MESSAGES = {
  NotAuthorizedException: "Wrong email or password.",
  UserNotFoundException: "Wrong email or password.",
  UserNotConfirmedException: "Please verify your email first: open the link NexSat sent you.",
  PasswordResetRequiredException: "This account needs a new password. Use Forgot password to choose one.",
  UsernameExistsException: "An account with this email already exists. Log in instead.",
  InvalidPasswordException: "The password needs at least 8 characters, with an upper-case letter, a lower-case letter and a number.",
  InvalidParameterException: "Please check what you entered and try again.",
  CodeMismatchException: "That code is not right. Check the email and try again.",
  ExpiredCodeException: "That code has expired. Ask for a new one.",
  CodeDeliveryFailureException: "The email could not be sent. Check the address and try again.",
  LimitExceededException: "Too many attempts. Please wait a few minutes and try again.",
  TooManyRequestsException: "Too many attempts. Please wait a few minutes and try again.",
  TooManyFailedAttemptsException: "Too many attempts. Please wait a few minutes and try again.",
};

function cognito(target, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = https.request(`https://cognito-idp.${REGION}.amazonaws.com/`, {
      method: "POST", timeout: 20000,
      headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": "AWSCognitoIdentityProviderService." + target, "Content-Length": data.length },
    }, (r) => {
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => {
        let j = {};
        try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not json */ }
        if (r.statusCode === 200) return resolve(j);
        const code = String(j.__type || "").split("#").pop();
        let msg = MESSAGES[code] || "The sign-in service refused the request.";
        if (code === "NotAuthorizedException" && /disabled/i.test(j.message || "")) msg = "This account is disabled.";
        const e = new Error(msg); e.code = code; reject(e);
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => { const e = new Error("The sign-in service is unavailable. Check your connection."); e.unavailable = true; reject(e); });
    req.end(data);
  });
}

function claims(idToken) {
  try { return JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8")); } catch { return {}; }
}

function create(file) {
  let session = null; // { id, exp, refresh, email, name, admin }
  let pendingChallenge = null; // { email, session } while a first sign-in password change is open; never leaves this process

  function remember(result, refresh) {
    const a = result.AuthenticationResult;
    const c = claims(a.IdToken);
    session = {
      id: a.IdToken, exp: Date.now() + a.ExpiresIn * 1000 - 60000, refresh: a.RefreshToken || refresh,
      email: c.email || "", name: c.name || "", admin: (c["cognito:groups"] || []).includes("admin"),
    };
    log.addSecret(session.id);
    log.addSecret(session.refresh);
    try {
      if (safeStorage.isEncryptionAvailable()) fs.writeFileSync(file, safeStorage.encryptString(JSON.stringify({ refresh: session.refresh, email: session.email, name: session.name })));
    } catch (e) { log.warn("sign-in could not be stored", e.message); }
    return session;
  }

  function forget() {
    session = null;
    try { fs.unlinkSync(file); } catch { /* none */ }
  }

  return {
    // Restore a stored sign-in at start. Quietly stays signed out if there is none or it has expired.
    async restore() {
      try {
        if (!fs.existsSync(file) || !safeStorage.isEncryptionAvailable()) return null;
        const saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
        log.addSecret(saved.refresh);
        const r = await cognito("InitiateAuth", { AuthFlow: "REFRESH_TOKEN_AUTH", ClientId: CLIENT, AuthParameters: { REFRESH_TOKEN: saved.refresh } });
        return remember(r, saved.refresh);
      } catch (e) {
        if (!e.unavailable) forget(); // expired or revoked: ask again. Offline: keep the stored sign-in for next time.
        log.info("stored sign-in not restored:", e.unavailable ? "sign-in service unavailable" : "expired");
        return null;
      }
    },

    async login(email, password) {
      const r = await cognito("InitiateAuth", { AuthFlow: "USER_PASSWORD_AUTH", ClientId: CLIENT, AuthParameters: { USERNAME: String(email).trim(), PASSWORD: String(password) } });
      if (r.ChallengeName === "NEW_PASSWORD_REQUIRED") {
        // An account an administrator created: the person chooses their own password before the first sign-in.
        pendingChallenge = { email: String(email).trim(), session: r.Session };
        const e = new Error("Choose your own password to finish signing in."); e.code = "NewPasswordRequired"; throw e;
      }
      if (r.ChallengeName) throw new Error("This account needs extra sign-in steps the desktop app does not support yet. Please contact support.");
      return remember(r);
    },

    async newPassword(password) {
      if (!pendingChallenge) throw new Error("Log in again first.");
      const p = pendingChallenge;
      const r = await cognito("RespondToAuthChallenge", { ClientId: CLIENT, ChallengeName: "NEW_PASSWORD_REQUIRED", Session: p.session,
        ChallengeResponses: { USERNAME: p.email, NEW_PASSWORD: String(password) } });
      if (r.ChallengeName) throw new Error("This account needs extra sign-in steps the desktop app does not support yet. Please contact support.");
      pendingChallenge = null;
      return remember(r);
    },

    // Account creation, the same calls the web platform makes. Cognito emails the verification link or code itself.
    async signup(name, email, org, password) {
      const attrs = [{ Name: "email", Value: String(email).trim() }, { Name: "name", Value: String(name).trim() }];
      if (org && String(org).trim()) attrs.push({ Name: "custom:organisation", Value: String(org).trim() });
      const r = await cognito("SignUp", { ClientId: CLIENT, Username: String(email).trim(), Password: String(password), UserAttributes: attrs });
      return { confirmed: !!r.UserConfirmed, medium: (r.CodeDeliveryDetails || {}).DeliveryMedium || "EMAIL" };
    },
    confirm(email, code) { return cognito("ConfirmSignUp", { ClientId: CLIENT, Username: String(email).trim(), ConfirmationCode: String(code).trim() }); },
    resend(email) { return cognito("ResendConfirmationCode", { ClientId: CLIENT, Username: String(email).trim() }); },
    forgot(email) { return cognito("ForgotPassword", { ClientId: CLIENT, Username: String(email).trim() }); },
    reset(email, code, password) {
      return cognito("ConfirmForgotPassword", { ClientId: CLIENT, Username: String(email).trim(), ConfirmationCode: String(code).trim(), Password: String(password) });
    },

    // A valid ID token for "Authorization: Bearer", refreshed when close to expiry; "" when signed out.
    async bearer() {
      if (!session) return "";
      if (Date.now() < session.exp) return session.id;
      try {
        const r = await cognito("InitiateAuth", { AuthFlow: "REFRESH_TOKEN_AUTH", ClientId: CLIENT, AuthParameters: { REFRESH_TOKEN: session.refresh } });
        return remember(r, session.refresh).id;
      } catch (e) {
        if (e.unavailable) return "";
        log.info("sign-in expired");
        forget();
        return "";
      }
    },

    async logout() {
      const s = session;
      forget();
      if (s && s.refresh) { try { await cognito("RevokeToken", { ClientId: CLIENT, Token: s.refresh }); } catch { /* already gone */ } }
    },

    user() { return session ? { email: session.email, name: session.name, admin: session.admin } : null; },
  };
}

module.exports = { create };
