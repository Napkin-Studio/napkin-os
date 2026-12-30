// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Signing in.
//!
//! Every account is named `user@agency` (no dot after the agency): the part
//! after the `@` is the agency, whose workspace the person works in, and the
//! whole name is the person the decision chain records. Accounts are made by
//! an admin only (owner, 2026-10-04: invite only, no open sign-up).
//!
//! Who decides a sign-in is a [`Provider`]:
//! - [`Cognito`] on AWS: the user pool holds the accounts and their passwords
//!   (USER_PASSWORD_AUTH, NEW_PASSWORD_REQUIRED on the first sign-in, with
//!   the temporary password an admin gave);
//! - [`Local`] for development and tests: a JSON file of accounts with argon2
//!   hashes, the same flow, no AWS;
//! - [`Roster`]: no passwords. A user name and an agency name that are on the
//!   roster file are enough (owner, 2026-10-05, staging only). Nothing proves
//!   the person is who they type, so every sign-in is logged with its source
//!   IP; see features/no-password-sign-in.clan.
//!
//! A password provider may keep the People list as a gate ([`Gate`],
//! features/uat-password-sign-in.clan): then a name must be active on the list
//! as well as hold a password. A name that is not is refused with the same
//! words as a wrong password, and the provider is not asked, so the answer
//! says nothing about who exists. The name shown is the list's; a person
//! removed from the People page is signed out at their next request.
//!
//! The claim: the people on the list when passwords were turned on, but the
//! people admins, are flagged once ([`crate::people::People::open_claims`]). Such a person may
//! sign in once with a blank password: the server signs in for them with a
//! temporary password derived from the claim secret ([`claim_password`]),
//! which an admin gave their account, and only the choose-your-password step
//! may follow. Their first proven sign-in, or an admin, closes the claim.
//! Refused attempts are counted ([`Limiter`]): ten in fifteen minutes for
//! one account from one address, fifty for one address, and the next is
//! answered 429.
//!
//! A signed-in person carries a session cookie: their account and its expiry,
//! signed with the server's secret (HMAC-SHA256). It is stateless, so any of
//! several servers behind a load balancer reads it, and nothing is stored.
//! It is marked `pw` when a password proved it; a password server takes only
//! marked cookies, so a roster-era cookie is no session after the switch
//! (the roster takes both, so a rollback keeps people in).

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine as _;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::people::People;

pub const SESSION_COOKIE: &str = "napkin_session";
/// The one answer to a wrong password, a name not on the list and a claim
/// that cannot be made: byte for byte the same, so it tells nobody who exists.
pub const NO_MATCH: &str = "That name and password do not match.";
/// A Cognito temporary password past its seven days.
pub const TEMPORARY_EXPIRED: &str =
    "Your temporary password has run out. Ask your studio admin for a new one.";
/// The answer once [`Limiter`] has counted too many tries.
pub const TOO_MANY: &str = "Too many tries. Wait a few minutes and try again.";
/// How long a sign-in lasts.
pub const SESSION_SECS: u64 = 7 * 24 * 3600;

/// A signed-in person: `engineer@napkin`, working in agency `napkin`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Account {
    pub username: String,
    pub agency: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl Account {
    /// `user@agency`, lower case, no dot after the agency: the only shape
    /// accepted. The agency names a workspace, so it is kept to letters,
    /// digits and hyphens.
    pub fn parse_username(raw: &str) -> Option<(String, String)> {
        let u = raw.trim().to_ascii_lowercase();
        let (user, agency) = u.split_once('@')?;
        let user_ok = !user.is_empty()
            && user.len() <= 64
            && user
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
        let agency_ok = !agency.is_empty()
            && agency.len() <= 40
            && agency
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
            && !agency.starts_with('-');
        (user_ok && agency_ok).then(|| (u.clone(), agency.to_string()))
    }
}

/// What a sign-in attempt comes to.
#[derive(Debug)]
pub enum SignIn {
    Done(Account),
    /// The first sign-in with a temporary password: the person chooses their
    /// own. `session` is what finishing it needs (Cognito's challenge session).
    NewPassword {
        session: String,
    },
    Refused(String),
}

pub enum Provider {
    Local(Local),
    Cognito(Cognito),
    Roster(Roster),
}

impl Provider {
    /// Whether signing in asks for a password. The shell shows the password
    /// field, and the choose-password step exists, only when it does.
    pub fn uses_passwords(&self) -> bool {
        !matches!(self, Provider::Roster(_))
    }

    /// The People list a password provider keeps as its gate.
    fn gate(&self) -> Option<&Gate> {
        match self {
            Provider::Local(l) => l.gate.as_ref(),
            Provider::Cognito(c) => c.gate.as_ref(),
            Provider::Roster(_) => None,
        }
    }

    /// The people store behind sign-in, for the People routes: the roster's
    /// own, or the list a password provider keeps. None without one.
    pub fn people(&self) -> Option<&People> {
        match self {
            Provider::Roster(r) => Some(r.people()),
            _ => self.gate().map(|g| &*g.people),
        }
    }

    /// Welcome emails and password links, when this server sends them.
    pub fn invites(&self) -> Option<Arc<crate::invites::Invites>> {
        self.gate().and_then(|g| g.invites.clone())
    }

    /// The people store as shared, for work that outlives a borrow.
    pub fn people_arc(&self) -> Option<Arc<People>> {
        match self {
            Provider::Roster(r) => Some(r.people.clone()),
            _ => self.gate().map(|g| g.people.clone()),
        }
    }

    /// Whether a blank password can claim an account here: the list is kept
    /// and the claim secret is set.
    pub fn takes_claims(&self) -> bool {
        self.gate().is_some_and(|g| g.claim_secret.is_some())
    }

    /// The count of refused and blank tries, where there are passwords.
    pub fn limiter(&self) -> Option<&Limiter> {
        match self {
            Provider::Local(l) => Some(&l.limiter),
            Provider::Cognito(c) => Some(&c.limiter),
            Provider::Roster(_) => None,
        }
    }

    /// Whether a signed-in session still stands: a person removed from the
    /// People page is signed out at their next request, under the roster and
    /// wherever a password provider keeps the list.
    pub fn still_allowed(&self, username: &str) -> bool {
        match self {
            Provider::Roster(r) => r.people.active(username).is_some(),
            _ => match self.gate() {
                Some(g) => g.people.active(username).is_some(),
                None => true,
            },
        }
    }

    /// Whether a session issued at `issued` (Unix seconds) still stands: as
    /// [`Self::still_allowed`], and no admin's "sign out everywhere" came
    /// after it (features/welcome-invites.clan).
    pub fn session_stands(&self, username: &str, issued: u64) -> bool {
        match self.people() {
            Some(people) => people.session_stands(username, issued),
            None => true,
        }
    }

    /// The password provider itself, without the gate.
    async fn ask(&self, username: &str, password: &str) -> SignIn {
        match self {
            Provider::Local(l) => l.sign_in(username, password),
            Provider::Cognito(c) => c.sign_in(username, password).await,
            Provider::Roster(r) => r.sign_in(username),
        }
    }

    /// `ip` is the client the sign-in log names; a claim closed by this
    /// sign-in records it.
    pub async fn sign_in(&self, username: &str, password: &str, ip: &str) -> SignIn {
        let Some((username, _)) = Account::parse_username(username) else {
            return SignIn::Refused("Use your user name and your agency's name.".into());
        };
        if let Provider::Roster(r) = self {
            return r.sign_in(&username);
        }
        let Some(gate) = self.gate() else {
            return self.ask(&username, password).await;
        };
        // not on the list: the provider is not asked
        let Some(person) = gate.people.active(&username) else {
            return no_match();
        };
        let out = if password.is_empty() {
            // the claim: only the choose-your-password step may follow
            let Some(temporary) = gate.temporary(&person) else {
                return no_match();
            };
            match self.ask(&username, &temporary).await {
                SignIn::NewPassword { session } => SignIn::NewPassword { session },
                _ => return no_match(),
            }
        } else {
            self.ask(&username, password).await
        };
        gate.finish(out, ip)
    }

    pub async fn new_password(&self, username: &str, session: &str, new: &str, ip: &str) -> SignIn {
        let Some((username, _)) = Account::parse_username(username) else {
            return SignIn::Refused("Use your sign-in name, like name@agency.".into());
        };
        if let Some(why) = weak(new) {
            return SignIn::Refused(why.into());
        }
        if let Some(gate) = self.gate() {
            if gate.people.active(&username).is_none() {
                return no_match();
            }
        }
        let out = match self {
            Provider::Local(l) => l.new_password(&username, session, new),
            Provider::Cognito(c) => c.new_password(&username, session, new).await,
            Provider::Roster(_) => SignIn::Refused("This studio has no passwords.".into()),
        };
        match self.gate() {
            Some(gate) => gate.finish(out, ip),
            None => out,
        }
    }
}

fn no_match() -> SignIn {
    SignIn::Refused(NO_MATCH.into())
}

// ── the People list as a gate, and the claim ────────────────────────────────

/// The People list a password provider keeps (`NAPKIN_AUTH_ROSTER` under
/// `NAPKIN_AUTH=local|cognito`), and the claim secret when one is set.
pub struct Gate {
    people: Arc<People>,
    claim_secret: Option<Vec<u8>>,
    invites: Option<Arc<crate::invites::Invites>>,
}

impl Gate {
    pub fn new(people: Arc<People>) -> Self {
        Self {
            people,
            claim_secret: None,
            invites: None,
        }
    }

    /// Welcome emails and password links (features/welcome-invites.clan).
    pub fn invites(mut self, invites: Arc<crate::invites::Invites>) -> Self {
        self.invites = Some(invites);
        self
    }

    /// The claim secret, when set.
    pub fn claim_secret(&self) -> Option<&[u8]> {
        self.claim_secret.as_deref()
    }

    /// The claim secret (`NAPKIN_CLAIM_SECRET`): without it, a blank password
    /// claims nothing.
    pub fn claims(mut self, secret: &[u8]) -> Self {
        self.claim_secret = Some(secret.to_vec());
        self
    }

    /// The temporary password a flagged person's blank sign-in uses.
    fn temporary(&self, person: &crate::people::PersonRec) -> Option<String> {
        let secret = self.claim_secret.as_deref()?;
        if !person.claimable {
            return None;
        }
        Some(claim_password(secret, &person.id))
    }

    /// After the provider: a proven sign-in must still be on the list, takes
    /// the list's name, and closes the person's claim if one was open.
    fn finish(&self, out: SignIn, ip: &str) -> SignIn {
        let SignIn::Done(mut account) = out else {
            return out;
        };
        let Some(person) = self.people.active(&account.username) else {
            return no_match();
        };
        if person.name.is_some() {
            account.name = person.name.clone();
        }
        if person.claimable {
            if let Err(e) = self.people.claimed(&account.username, ip) {
                tracing::error!(target: "napkin_web::people", account = %account.username, error = ?e, "the claim could not be closed");
            }
        }
        SignIn::Done(account)
    }
}

/// The temporary password a claim signs in with: `Napkin-` and the first 16
/// lower-case hex characters of HMAC-SHA256(secret, the lower-case handle),
/// then `7` (24 characters; a letter and a number, as the pool asks).
/// `infra/scripts/create-users.sh` makes the same one with openssl.
pub fn claim_password(secret: &[u8], handle: &str) -> String {
    let mut m = Hmac::<Sha256>::new_from_slice(secret).expect("any key length");
    m.update(handle.trim().to_lowercase().as_bytes());
    let digest = m.finalize().into_bytes();
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("Napkin-{hex}7")
}

// ── counting tries ──────────────────────────────────────────────────────────

/// Refused tries one account may have from one address in [`TRY_WINDOW`].
pub const TRY_LIMIT: usize = 10;
/// Refused tries one address may have in [`TRY_WINDOW`], whatever the names.
pub const IP_LIMIT: usize = 50;
pub const TRY_WINDOW: Duration = Duration::from_secs(15 * 60);
/// The most names and addresses kept; past it the oldest go.
const MAX_KEYS: usize = 10_000;
/// How often old tries are swept out.
const PRUNE_EVERY: Duration = Duration::from_secs(60);
/// Longer names and addresses are cut to this before they are kept.
const KEY_MAX: usize = 120;

/// Refused sign-in tries, in this server's memory (each task behind the load
/// balancer counts its own): per account and address together, so nobody can
/// lock someone else out from elsewhere, and per address, more loosely. A
/// blank password that reaches the choose-your-password step is not refused.
#[derive(Default)]
pub struct Limiter {
    tries: Mutex<Tries>,
}

#[derive(Default)]
struct Tries {
    by_key: HashMap<String, Vec<Instant>>,
    pruned: Option<Instant>,
}

impl Tries {
    /// Sweep out tries older than the window, at most once a [`PRUNE_EVERY`].
    fn prune(&mut self) {
        let due = match self.pruned {
            Some(at) => at.elapsed() >= PRUNE_EVERY,
            None => true,
        };
        if due {
            self.pruned = Some(Instant::now());
            self.by_key.retain(|_, v| {
                v.retain(|at| at.elapsed() < TRY_WINDOW);
                !v.is_empty()
            });
        }
    }

    /// The recent tries under `key`.
    fn count(&mut self, key: &str) -> usize {
        match self.by_key.get_mut(key) {
            Some(v) => {
                v.retain(|at| at.elapsed() < TRY_WINDOW);
                v.len()
            }
            None => 0,
        }
    }

    fn push(&mut self, key: String) {
        if !self.by_key.contains_key(&key) && self.by_key.len() >= MAX_KEYS {
            // full: the key whose last try is oldest goes
            let oldest = self
                .by_key
                .iter()
                .min_by_key(|(_, v)| v.last().copied())
                .map(|(k, _)| k.clone());
            if let Some(k) = oldest {
                self.by_key.remove(&k);
            }
        }
        self.by_key.entry(key).or_default().push(Instant::now());
    }
}

fn cut(s: &str) -> &str {
    match s.char_indices().nth(KEY_MAX) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

impl Limiter {
    /// The account-and-address key; None for a name that is not `user@agency`.
    fn pair(account: &str, ip: &str) -> Option<String> {
        let (account, _) = Account::parse_username(cut(account))?;
        Some(format!("pair:{account} {}", cut(ip)))
    }

    fn ip(ip: &str) -> String {
        format!("ip:{}", cut(ip))
    }

    /// Whether this account from this address, or this address, has used up its tries.
    pub fn blocked(&self, account: &str, ip: &str) -> bool {
        let mut t = self.tries.lock().unwrap();
        t.prune();
        if let Some(k) = Self::pair(account, ip) {
            if t.count(&k) >= TRY_LIMIT {
                return true;
            }
        }
        t.count(&Self::ip(ip)) >= IP_LIMIT
    }

    /// One refused try.
    pub fn failed(&self, account: &str, ip: &str) {
        let mut t = self.tries.lock().unwrap();
        t.prune();
        if let Some(k) = Self::pair(account, ip) {
            t.push(k);
        }
        t.push(Self::ip(ip));
    }

    /// A sign-in that went through clears this account's tries from this address.
    pub fn succeeded(&self, account: &str, ip: &str) {
        if let Some(k) = Self::pair(account, ip) {
            self.tries.lock().unwrap().by_key.remove(&k);
        }
    }
}

/// The password rule, said the same way whoever checks it: at least 10
/// characters, with a letter and a number (the Cognito pool asks the same).
/// Why a new password is too weak, if it is.
pub fn weak_password(p: &str) -> Option<&'static str> {
    weak(p)
}

fn weak(p: &str) -> Option<&'static str> {
    if p.chars().count() < 10 {
        return Some("Choose a password of at least 10 characters.");
    }
    if !p.chars().any(|c| c.is_alphabetic()) || !p.chars().any(|c| c.is_ascii_digit()) {
        return Some("Use at least one letter and one number.");
    }
    None
}

// ── sessions ────────────────────────────────────────────────────────────────

/// Signs and reads session cookies.
pub struct Sessions {
    key: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
struct Claims {
    #[serde(flatten)]
    account: Account,
    exp: u64,
    /// A password proved this sign-in (absent in a cookie from before the mark: false).
    #[serde(default)]
    pw: bool,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl Sessions {
    /// A secret of at least 32 bytes, or the server refuses to start with
    /// sign-in on: a short key is a forgeable session.
    pub fn new(secret: &[u8]) -> Result<Self, String> {
        if secret.len() < 32 {
            return Err("NAPKIN_SESSION_SECRET must be at least 32 bytes".into());
        }
        Ok(Self {
            key: secret.to_vec(),
        })
    }

    fn mac(&self, body: &str) -> String {
        let mut m = Hmac::<Sha256>::new_from_slice(&self.key).expect("any key length");
        m.update(body.as_bytes());
        B64.encode(m.finalize().into_bytes())
    }

    /// A cookie for `account`; `proven` when a password proved the sign-in
    /// (the provider uses passwords).
    pub fn issue(&self, account: &Account, proven: bool) -> String {
        let claims = Claims {
            account: account.clone(),
            exp: now() + SESSION_SECS,
            pw: proven,
        };
        let body = B64.encode(serde_json::to_vec(&claims).unwrap_or_default());
        let sig = self.mac(&body);
        format!("{body}.{sig}")
    }

    /// As [`Self::read`], with when the cookie was issued (Unix seconds).
    pub fn read_issued(&self, cookie: &str) -> Option<(Account, bool, u64)> {
        let (body, _) = cookie.split_once('.')?;
        let (account, pw) = self.read(cookie)?;
        let claims: Claims = serde_json::from_slice(&B64.decode(body).ok()?).ok()?;
        Some((account, pw, claims.exp.saturating_sub(SESSION_SECS)))
    }

    /// The account a cookie names, and whether a password proved it, when its
    /// signature holds and it has not run out.
    pub fn read(&self, cookie: &str) -> Option<(Account, bool)> {
        let (body, sig) = cookie.split_once('.')?;
        let mut m = Hmac::<Sha256>::new_from_slice(&self.key).ok()?;
        m.update(body.as_bytes());
        m.verify_slice(&B64.decode(sig).ok()?).ok()?;
        let claims: Claims = serde_json::from_slice(&B64.decode(body).ok()?).ok()?;
        (claims.exp > now()).then_some((claims.account, claims.pw))
    }
}

// ── local accounts ──────────────────────────────────────────────────────────

/// Accounts in a JSON file: `{ "engineer@napkin": { name, hash, must_change } }`.
/// For development and tests; the same flow as Cognito.
pub struct Local {
    path: PathBuf,
    lock: Mutex<()>,
    gate: Option<Gate>,
    limiter: Limiter,
}

#[derive(Clone, Serialize, Deserialize)]
struct LocalUser {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    hash: String,
    /// A temporary password an admin set: the first sign-in changes it.
    #[serde(default)]
    must_change: bool,
    /// The one-time token a sign-in with the temporary password hands out,
    /// which choosing the new password must give back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    challenge: Option<String>,
}

fn hash(password: &str) -> String {
    use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
    let salt = SaltString::generate(&mut OsRng);
    argon2::Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .unwrap_or_default()
}

fn verify(password: &str, stored: &str) -> bool {
    use argon2::password_hash::{PasswordHash, PasswordVerifier};
    PasswordHash::new(stored)
        .map(|h| {
            argon2::Argon2::default()
                .verify_password(password.as_bytes(), &h)
                .is_ok()
        })
        .unwrap_or(false)
}

impl Local {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
            gate: None,
            limiter: Limiter::default(),
        }
    }

    /// Keep the People list as the gate.
    pub fn listed(mut self, gate: Gate) -> Self {
        self.gate = Some(gate);
        self
    }

    fn load(&self) -> BTreeMap<String, LocalUser> {
        std::fs::read(&self.path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    fn save(&self, users: &BTreeMap<String, LocalUser>) -> std::io::Result<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(users)?)?;
        std::fs::rename(tmp, &self.path)
    }

    /// An admin adds an account with a temporary password (the first sign-in
    /// changes it). Refuses a name that is not `user@agency`.
    pub fn add(&self, username: &str, temporary: &str, name: Option<&str>) -> Result<(), String> {
        let (u, _) = Account::parse_username(username).ok_or("the name must be user@agency")?;
        let _g = self.lock.lock().unwrap();
        let mut users = self.load();
        users.insert(
            u,
            LocalUser {
                name: name.map(String::from),
                hash: hash(temporary),
                must_change: true,
                challenge: None,
            },
        );
        self.save(&users).map_err(|e| e.to_string())
    }

    /// Set an account's password for good (an emailed password link).
    pub fn set_password(&self, username: &str, password: &str) -> Result<(), String> {
        let _g = self.lock.lock().unwrap();
        let mut users = self.load();
        let user = users.get_mut(username).ok_or("no such account")?;
        user.hash = hash(password);
        user.must_change = false;
        user.challenge = None;
        self.save(&users).map_err(|e| e.to_string())
    }

    fn account(username: &str, user: &LocalUser) -> Account {
        let (u, agency) = Account::parse_username(username).unwrap_or_default();
        Account {
            username: u,
            agency,
            name: user.name.clone(),
        }
    }

    fn sign_in(&self, username: &str, password: &str) -> SignIn {
        let _g = self.lock.lock().unwrap();
        let mut users = self.load();
        match users.get_mut(username) {
            Some(user) if verify(password, &user.hash) => {
                if user.must_change {
                    // proof the temporary password was given, good for one change
                    let token = uuid::Uuid::new_v4().to_string();
                    user.challenge = Some(token.clone());
                    match self.save(&users) {
                        Ok(()) => SignIn::NewPassword { session: token },
                        Err(e) => SignIn::Refused(format!("Sign-in could not be saved ({e}).")),
                    }
                } else {
                    SignIn::Done(Self::account(username, user))
                }
            }
            _ => no_match(),
        }
    }

    fn new_password(&self, username: &str, session: &str, new: &str) -> SignIn {
        let _g = self.lock.lock().unwrap();
        let mut users = self.load();
        let Some(user) = users.get_mut(username) else {
            return no_match();
        };
        if !user.must_change || user.challenge.as_deref() != Some(session) {
            return SignIn::Refused("Sign in again with your temporary password.".into());
        }
        user.hash = hash(new);
        user.must_change = false;
        user.challenge = None;
        let account = Self::account(username, user);
        match self.save(&users) {
            Ok(()) => SignIn::Done(account),
            Err(e) => SignIn::Refused(format!("The new password could not be saved ({e}).")),
        }
    }
}

// ── the roster: names, no passwords ─────────────────────────────────────────

/// The people who may sign in: the people store (crate::people), seeded once
/// from the roster file (`user@agency<TAB>Display name`, the format of
/// infra/scripts/accounts.napkin.tsv). Changed from the People page, and read
/// at each sign-in, so a person added there signs in without a restart.
pub struct Roster {
    people: std::sync::Arc<crate::people::People>,
}

impl Roster {
    /// The store in `store_dir`, seeded from the roster file `seed` the first
    /// time. Refuses to start on a store or seed that cannot be read or names no one.
    pub fn open(store_dir: PathBuf, seed: &std::path::Path) -> Result<Self, String> {
        Ok(Self {
            people: std::sync::Arc::new(crate::people::People::open(store_dir, seed)?),
        })
    }

    /// The store behind it, for the People routes.
    pub fn people(&self) -> &crate::people::People {
        &self.people
    }

    fn sign_in(&self, username: &str) -> SignIn {
        match self.people.active(username) {
            Some(p) => {
                let (u, agency) = Account::parse_username(username).unwrap_or_default();
                SignIn::Done(Account {
                    username: u,
                    agency,
                    name: p.name,
                })
            }
            None => SignIn::Refused(
                "That name is not on this studio's list. Ask your studio admin to add you.".into(),
            ),
        }
    }
}

/// Where a request came from, for the sign-in log: the client the load
/// balancer saw, else `direct`. The load balancer appends the peer it saw to
/// `X-Forwarded-For`, so that is the right-most entry; the ones before it are
/// whatever the caller sent.
pub fn client_ip(headers: &axum::http::HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit(',').next())
        .map(|ip| ip.trim().to_string())
        .filter(|ip| !ip.is_empty())
        .unwrap_or_else(|| "direct".into())
}

// ── Amazon Cognito ──────────────────────────────────────────────────────────

/// A Cognito user pool's app client (no client secret, USER_PASSWORD_AUTH).
/// The pool is the authority for the accounts and their passwords; the
/// tokens it answers with come straight from it over TLS, so their claims
/// are read, not re-verified.
pub struct Cognito {
    endpoint: String,
    client_id: String,
    http: reqwest::Client,
    gate: Option<Gate>,
    limiter: Limiter,
}

impl Cognito {
    pub fn new(region: &str, client_id: &str) -> Self {
        Self {
            endpoint: format!("https://cognito-idp.{region}.amazonaws.com/"),
            client_id: client_id.to_string(),
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .build()
                .unwrap_or_default(),
            gate: None,
            limiter: Limiter::default(),
        }
    }

    /// Keep the People list as the gate.
    pub fn listed(mut self, gate: Gate) -> Self {
        self.gate = Some(gate);
        self
    }

    async fn call(
        &self,
        target: &str,
        body: serde_json::Value,
    ) -> Result<serde_json::Value, (String, String)> {
        let r = self
            .http
            .post(&self.endpoint)
            .header("Content-Type", "application/x-amz-json-1.1")
            .header(
                "X-Amz-Target",
                format!("AWSCognitoIdentityProviderService.{target}"),
            )
            .json(&body)
            .send()
            .await
            .map_err(|e| ("Network".to_string(), e.to_string()))?;
        let ok = r.status().is_success();
        let v: serde_json::Value = r.json().await.unwrap_or(serde_json::Value::Null);
        if ok {
            return Ok(v);
        }
        let kind = v["__type"]
            .as_str()
            .unwrap_or("Error")
            .rsplit('#')
            .next()
            .unwrap_or("Error")
            .to_string();
        Err((kind, v["message"].as_str().unwrap_or("").to_string()))
    }

    fn refused((kind, msg): (String, String)) -> SignIn {
        // Cognito: "Temporary password has expired and must be reset by an administrator."
        let lower = msg.to_ascii_lowercase();
        let expired = lower.contains("temporary password has expired");
        SignIn::Refused(match kind.as_str() {
            "NotAuthorizedException" if expired => TEMPORARY_EXPIRED.into(),
            "NotAuthorizedException" | "UserNotFoundException" => NO_MATCH.into(),
            "InvalidPasswordException" => format!("That password is not allowed: {msg}"),
            "PasswordResetRequiredException" => "Your password has to be reset by an admin.".into(),
            "TooManyRequestsException" | "LimitExceededException" => {
                "Too many tries. Wait a minute and try again.".into()
            }
            "Network" => "Sign-in could not be reached. Try again.".into(),
            _ => format!("Sign-in failed ({kind})."),
        })
    }

    fn done(username: &str, v: &serde_json::Value) -> SignIn {
        // the name the admin gave the account, from the ID token's claims
        let name = v["AuthenticationResult"]["IdToken"]
            .as_str()
            .and_then(|t| t.split('.').nth(1))
            .and_then(|p| B64.decode(p.trim_end_matches('=')).ok())
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
            .and_then(|c| c["name"].as_str().map(String::from));
        let (u, agency) = Account::parse_username(username).unwrap_or_default();
        SignIn::Done(Account {
            username: u,
            agency,
            name,
        })
    }

    async fn sign_in(&self, username: &str, password: &str) -> SignIn {
        let body = serde_json::json!({
            "AuthFlow": "USER_PASSWORD_AUTH",
            "ClientId": self.client_id,
            "AuthParameters": { "USERNAME": username, "PASSWORD": password },
        });
        match self.call("InitiateAuth", body).await {
            Ok(v) if v["ChallengeName"] == "NEW_PASSWORD_REQUIRED" => SignIn::NewPassword {
                session: v["Session"].as_str().unwrap_or("").to_string(),
            },
            Ok(v) if v.get("AuthenticationResult").is_some() => Self::done(username, &v),
            Ok(v) => SignIn::Refused(format!(
                "Sign-in asked for a step this app does not support ({}).",
                v["ChallengeName"].as_str().unwrap_or("unknown")
            )),
            Err(e) => Self::refused(e),
        }
    }

    async fn new_password(&self, username: &str, session: &str, new: &str) -> SignIn {
        let body = serde_json::json!({
            "ChallengeName": "NEW_PASSWORD_REQUIRED",
            "ClientId": self.client_id,
            "Session": session,
            "ChallengeResponses": { "USERNAME": username, "NEW_PASSWORD": new },
        });
        match self.call("RespondToAuthChallenge", body).await {
            Ok(v) if v.get("AuthenticationResult").is_some() => Self::done(username, &v),
            Ok(_) => SignIn::Refused("Sign in again with your temporary password.".into()),
            Err(e) => Self::refused(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_user_at_agency_is_a_sign_in_name() {
        assert_eq!(
            Account::parse_username(" Engineer@Napkin "),
            Some(("engineer@napkin".into(), "napkin".into()))
        );
        assert_eq!(
            Account::parse_username("john@javelin"),
            Some(("john@javelin".into(), "javelin".into()))
        );
        for bad in [
            "engineer",
            "@napkin",
            "a@b.com",
            "a@",
            "a b@napkin",
            "a@na pkin",
            "a@../x",
            "a@-x",
        ] {
            assert!(
                Account::parse_username(bad).is_none(),
                "{bad} must be refused"
            );
        }
    }

    #[test]
    fn a_session_cookie_is_signed_and_runs_out() {
        let s = Sessions::new(&[7u8; 32]).unwrap();
        let a = Account {
            username: "engineer@napkin".into(),
            agency: "napkin".into(),
            name: Some("Shrey".into()),
        };
        let c = s.issue(&a, true);
        assert_eq!(s.read(&c), Some((a.clone(), true)));
        // a cookie edited to name someone else fails its signature
        let (body, sig) = c.split_once('.').unwrap();
        let mut forged: serde_json::Value =
            serde_json::from_slice(&B64.decode(body).unwrap()).unwrap();
        forged["username"] = "visionary@napkin".into();
        let forged = format!("{}.{sig}", B64.encode(serde_json::to_vec(&forged).unwrap()));
        assert_eq!(s.read(&forged), None);
        // another server's key does not read it
        assert_eq!(Sessions::new(&[8u8; 32]).unwrap().read(&c), None);
        assert!(Sessions::new(b"short").is_err());
    }

    #[test]
    fn a_local_account_changes_its_temporary_password_on_first_sign_in() {
        let dir = tempfile::tempdir().unwrap();
        let l = Local::new(dir.path().join("users.json"));
        l.add("engineer@napkin", "Temporary-1234", Some("Shrey"))
            .unwrap();
        let session = match l.sign_in("engineer@napkin", "Temporary-1234") {
            SignIn::NewPassword { session } => session,
            other => panic!("expected the new-password step, got {other:?}"),
        };
        assert!(matches!(
            l.sign_in("engineer@napkin", "wrong"),
            SignIn::Refused(_)
        ));
        match l.new_password("engineer@napkin", &session, "MyOwnPassword9") {
            SignIn::Done(a) => assert_eq!(
                (a.username.as_str(), a.agency.as_str()),
                ("engineer@napkin", "napkin")
            ),
            other => panic!("{other:?}"),
        }
        // the temporary password no longer works; the chosen one does, straight in
        assert!(matches!(
            l.sign_in("engineer@napkin", "Temporary-1234"),
            SignIn::Refused(_)
        ));
        assert!(matches!(
            l.sign_in("engineer@napkin", "MyOwnPassword9"),
            SignIn::Done(_)
        ));
        // the challenge cannot be answered twice
        assert!(matches!(
            l.new_password("engineer@napkin", &session, "Another9password"),
            SignIn::Refused(_)
        ));
    }

    #[test]
    fn a_roster_name_signs_in_without_a_password_and_others_do_not() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("accounts.tsv");
        std::fs::write(
            &path,
            "# the studio's accounts\nengineer@napkin\tShrey\n\nmock@napkin\nnot a name\tX\n",
        )
        .unwrap();
        let r = Roster::open(dir.path().join("_people"), &path).unwrap();
        match r.sign_in("engineer@napkin") {
            SignIn::Done(a) => {
                assert_eq!(a.username, "engineer@napkin");
                assert_eq!(a.agency, "napkin");
                assert_eq!(a.name.as_deref(), Some("Shrey"));
            }
            other => panic!("{other:?}"),
        }
        match r.sign_in("mock@napkin") {
            SignIn::Done(a) => assert_eq!(a.name, None),
            other => panic!("{other:?}"),
        }
        assert!(matches!(r.sign_in("visionary@napkin"), SignIn::Refused(_)));
        assert!(matches!(r.sign_in("engineer@javelin"), SignIn::Refused(_)));
        // a person added to the store signs in without a restart
        r.people()
            .add(
                "engineer@napkin",
                &crate::people::NewPerson {
                    name: "Laurance".into(),
                    agency: "napkin".into(),
                    username: Some("visionary@napkin".into()),
                    email: None,
                },
            )
            .unwrap();
        assert!(matches!(r.sign_in("visionary@napkin"), SignIn::Done(_)));
        // a seed that names no one, or is missing, stops the server at its first start
        std::fs::write(&path, "# nobody yet\n").unwrap();
        assert!(Roster::open(dir.path().join("other"), &path).is_err());
        assert!(Roster::open(dir.path().join("x"), &dir.path().join("missing.tsv")).is_err());
    }

    #[tokio::test]
    async fn the_roster_provider_takes_no_password_and_has_no_password_step() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("accounts.tsv");
        std::fs::write(&path, "engineer@napkin\tShrey\n").unwrap();
        let p = Provider::Roster(Roster::open(dir.path().join("_people"), &path).unwrap());
        assert!(!p.uses_passwords());
        assert!(matches!(
            p.sign_in(" Engineer@Napkin ", "", "direct").await,
            SignIn::Done(_)
        ));
        assert!(matches!(
            p.new_password("engineer@napkin", "x", "Whatever-123", "direct")
                .await,
            SignIn::Refused(_)
        ));
    }

    #[test]
    fn the_sign_in_log_names_the_client_the_load_balancer_saw() {
        let mut h = axum::http::HeaderMap::new();
        assert_eq!(client_ip(&h), "direct");
        h.insert("x-forwarded-for", "203.0.113.7".parse().unwrap());
        assert_eq!(client_ip(&h), "203.0.113.7");
        // the load balancer appends the peer it saw; what the caller sent comes before
        h.insert("x-forwarded-for", "10.0.1.5, 203.0.113.7".parse().unwrap());
        assert_eq!(client_ip(&h), "203.0.113.7");
        h.insert("x-forwarded-for", "1.2.3.4, 203.0.113.7".parse().unwrap());
        assert_eq!(
            client_ip(&h),
            "203.0.113.7",
            "a spoofed first entry is not the client"
        );
    }

    #[test]
    fn a_weak_password_is_refused_with_the_rule() {
        assert!(weak("short1").is_some());
        assert!(weak("onlyletterslong").is_some());
        assert!(weak("letters-and-1-number").is_none());
    }

    // ── the list as a gate, the claim, the cookie mark ──────────────────────

    const SECRET: &[u8] = b"test-claim-secret-not-real";

    fn account(username: &str) -> Account {
        let (u, agency) = Account::parse_username(username).unwrap();
        Account {
            username: u,
            agency,
            name: None,
        }
    }

    /// A store seeded with engineer@napkin (Shrey Listed) and ann@napkin, and
    /// the path of a Local accounts file.
    fn listed(dir: &std::path::Path) -> (Arc<People>, PathBuf) {
        let seed = dir.join("accounts.tsv");
        std::fs::write(&seed, "engineer@napkin\tShrey Listed\nann@napkin\tAnn\n").unwrap();
        let people = Arc::new(People::open(dir.join("_people"), &seed).unwrap());
        (people, dir.join("users.json"))
    }

    /// Through the first sign-in with `temporary` to a cookie-worthy `Done`.
    async fn settle(p: &Provider, username: &str, temporary: &str, own: &str) -> SignIn {
        let session = match p.sign_in(username, temporary, "direct").await {
            SignIn::NewPassword { session } => session,
            other => return other,
        };
        p.new_password(username, &session, own, "direct").await
    }

    fn refused_with(out: &SignIn) -> &str {
        match out {
            SignIn::Refused(why) => why,
            other => panic!("expected a refusal, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_password_provider_with_the_list_lets_in_only_the_people_on_it() {
        let dir = tempfile::tempdir().unwrap();
        let (people, users) = listed(dir.path());
        let l = Local::new(users.clone());
        l.add("engineer@napkin", "Temporary-1234", Some("Shrey"))
            .unwrap();
        l.add("ann@napkin", "Temporary-5678", None).unwrap();
        l.add("visitor@napkin", "Visitor-123", None).unwrap();
        let p = Provider::Local(l.listed(Gate::new(people.clone())));
        assert!(p.uses_passwords());
        assert!(p.people().is_some());
        assert!(!p.takes_claims());

        // on the list: in, under the list's name
        match settle(&p, "engineer@napkin", "Temporary-1234", "MyOwnPassword9").await {
            SignIn::Done(a) => assert_eq!(a.name.as_deref(), Some("Shrey Listed")),
            other => panic!("{other:?}"),
        }
        assert!(p.still_allowed("engineer@napkin"));

        // an account not on the list: the generic words, and the provider is not asked
        let out = p.sign_in("visitor@napkin", "Visitor-123", "direct").await;
        assert_eq!(refused_with(&out), NO_MATCH);
        let kept = Local::new(users.clone()).load();
        assert!(kept["visitor@napkin"].challenge.is_none());
        assert!(!p.still_allowed("visitor@napkin"));

        // removed: the session stops, and the right password is refused
        assert!(matches!(
            settle(&p, "ann@napkin", "Temporary-5678", "AnnsOwnPassword1").await,
            SignIn::Done(_)
        ));
        people.remove("engineer@napkin", "ann@napkin").unwrap();
        assert!(!p.still_allowed("ann@napkin"));
        let out = p.sign_in("ann@napkin", "AnnsOwnPassword1", "direct").await;
        assert_eq!(refused_with(&out), NO_MATCH);

        // without the list, as before: no store, every session stands
        let bare = Provider::Local(Local::new(users));
        assert!(bare.people().is_none());
        assert!(bare.still_allowed("anyone@anywhere"));
        assert!(bare.limiter().is_some());
    }

    #[tokio::test]
    async fn a_flagged_person_claims_their_account_once_with_a_blank_password() {
        let dir = tempfile::tempdir().unwrap();
        let (people, users) = listed(dir.path());
        assert_eq!(people.open_claims(), Ok(1), "not the admin");
        let l = Local::new(users.clone());
        l.add("ann@napkin", &claim_password(SECRET, "ann@napkin"), None)
            .unwrap();
        let p = Provider::Local(l.listed(Gate::new(people.clone()).claims(SECRET)));
        assert!(p.takes_claims());

        let session = match p.sign_in("ann@napkin", "", "203.0.113.7").await {
            SignIn::NewPassword { session } => session,
            other => panic!("expected the new-password step, got {other:?}"),
        };
        assert!(
            people.active("ann@napkin").unwrap().claimable,
            "not before Done"
        );
        match p
            .new_password("ann@napkin", &session, "AnnsOwnPassword1", "203.0.113.7")
            .await
        {
            SignIn::Done(a) => assert_eq!(a.name.as_deref(), Some("Ann")),
            other => panic!("{other:?}"),
        }
        let ann = people.active("ann@napkin").unwrap();
        assert!(!ann.claimable);
        assert!(ann.claimed_at.is_some());
        assert_eq!(ann.claim_ip.as_deref(), Some("203.0.113.7"));

        // once only
        let out = p.sign_in("ann@napkin", "", "203.0.113.7").await;
        assert_eq!(refused_with(&out), NO_MATCH);
        assert!(matches!(
            p.sign_in("ann@napkin", "AnnsOwnPassword1", "direct").await,
            SignIn::Done(_)
        ));
        // the admin is never flagged: the same words
        let out = p.sign_in("engineer@napkin", "", "direct").await;
        assert_eq!(refused_with(&out), NO_MATCH);
    }

    #[tokio::test]
    async fn a_proven_password_sign_in_closes_an_open_claim() {
        let dir = tempfile::tempdir().unwrap();
        let (people, users) = listed(dir.path());
        people.open_claims().unwrap();
        let l = Local::new(users);
        l.add("ann@napkin", "Temporary-5678", None).unwrap();
        let p = Provider::Local(l.listed(Gate::new(people.clone()).claims(SECRET)));
        assert!(matches!(
            settle(&p, "ann@napkin", "Temporary-5678", "AnnsOwnPassword1").await,
            SignIn::Done(_)
        ));
        let ann = people.active("ann@napkin").unwrap();
        assert!(!ann.claimable);
        assert_eq!(ann.claim_ip.as_deref(), Some("direct"));
    }

    #[test]
    fn the_claim_password_is_the_fixed_vector() {
        let want = "Napkin-daa8bdb1a95430517";
        assert_eq!(claim_password(SECRET, "mock@napkin"), want);
        assert_eq!(claim_password(SECRET, "Mock@Napkin"), want);
        assert_eq!(claim_password(SECRET, " mock@napkin "), want);
        assert_eq!(want.len(), 24);
        assert!(weak(want).is_none(), "the pool's rule takes it");
        assert_ne!(claim_password(b"another-secret", "mock@napkin"), want);
    }

    #[test]
    fn the_cookie_is_marked_when_a_password_proved_it() {
        let s = Sessions::new(&[7u8; 32]).unwrap();
        let a = account("engineer@napkin");
        assert_eq!(s.read(&s.issue(&a, true)), Some((a.clone(), true)));
        assert_eq!(s.read(&s.issue(&a, false)), Some((a.clone(), false)));
        let signed = |claims: serde_json::Value| {
            let body = B64.encode(serde_json::to_vec(&claims).unwrap());
            let sig = s.mac(&body);
            format!("{body}.{sig}")
        };
        // a cookie from before the mark reads as unproven
        let old = signed(serde_json::json!({
            "username": "engineer@napkin", "agency": "napkin", "exp": now() + 60,
        }));
        assert_eq!(s.read(&old), Some((a.clone(), false)));
        // a field this build does not know still reads (a newer cookie after a rollback)
        let newer = signed(serde_json::json!({
            "username": "engineer@napkin", "agency": "napkin", "exp": now() + 60,
            "pw": true, "later": "ignored",
        }));
        assert_eq!(s.read(&newer), Some((a, true)));
    }

    #[test]
    fn an_expired_temporary_password_says_so() {
        let out = Cognito::refused((
            "NotAuthorizedException".into(),
            "Temporary password has expired and must be reset by an administrator.".into(),
        ));
        assert_eq!(refused_with(&out), TEMPORARY_EXPIRED);
        let out = Cognito::refused((
            "NotAuthorizedException".into(),
            "Incorrect username or password.".into(),
        ));
        assert_eq!(refused_with(&out), NO_MATCH);
        let out = Cognito::refused(("UserNotFoundException".into(), String::new()));
        assert_eq!(refused_with(&out), NO_MATCH);
    }

    #[test]
    fn ten_refused_tries_block_that_account_from_that_address_only() {
        let l = Limiter::default();
        let (ann, here, there) = ("ann@napkin", "203.0.113.7", "198.51.100.1");
        for _ in 0..TRY_LIMIT - 1 {
            l.failed(ann, here);
        }
        assert!(!l.blocked(ann, here));
        l.failed(ann, here);
        assert!(l.blocked(ann, here));
        assert!(l.blocked(" Ann@Napkin ", here), "the name as parsed");
        // nobody locks ann out from elsewhere, nor others out from here
        assert!(!l.blocked(ann, there));
        assert!(!l.blocked("someone@napkin", here));
        // a sign-in that went through clears the pair
        l.succeeded(ann, here);
        assert!(!l.blocked(ann, here));
    }

    #[test]
    fn an_address_has_a_looser_ceiling_whatever_the_names() {
        let l = Limiter::default();
        let here = "203.0.113.7";
        for i in 0..IP_LIMIT {
            let who = format!("person{i}@napkin");
            assert!(!l.blocked(&who, here), "{who}");
            l.failed(&who, here);
        }
        assert!(l.blocked("fresh@napkin", here));
        assert!(!l.blocked("fresh@napkin", "198.51.100.1"));
        // a name that is not user@agency is not kept, but still counts for the address
        let l = Limiter::default();
        l.failed("not a name", here);
        assert_eq!(l.tries.lock().unwrap().by_key.len(), 1);
    }

    #[test]
    fn the_count_keeps_at_most_ten_thousand_names_and_addresses() {
        let l = Limiter::default();
        for i in 0..MAX_KEYS + 50 {
            l.failed("not a name", &format!("10.0.{}.{}", i / 256, i % 256));
        }
        assert!(l.tries.lock().unwrap().by_key.len() <= MAX_KEYS);
        // a long address is cut before it is kept
        let l = Limiter::default();
        l.failed("not a name", &"9".repeat(1000));
        let t = l.tries.lock().unwrap();
        assert!(t.by_key.keys().all(|k| k.len() <= KEY_MAX + 3));
    }
}
