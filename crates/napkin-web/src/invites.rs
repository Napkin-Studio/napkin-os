// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Welcome emails and password links (features/welcome-invites.clan).
//!
//! - **Welcome:** the person's account gets the claim password (their first
//!   sign-in with a blank password asks them to choose their own), their claim
//!   is opened, and an email with their name, sign-in and the guide PDF goes out.
//! - **Password link:** an emailed, signed, single-use link (30 minutes) to
//!   choose a new password. "Forgot password?" and the admin's "Send password
//!   reset" both send it.
//!
//! The account directory (Cognito's admin API, or the local accounts file)
//! and the mailer (SES, or an outbox folder on a server without email) sit
//! behind traits, so tests use fakes.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

use crate::aws::Aws;
use crate::people::{People, PersonRec, Refusal};

pub type Fut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// How long a password link works.
pub const LINK_SECS: u64 = 30 * 60;

// ── the account directory ───────────────────────────────────────────────────

/// Where accounts and passwords live: Cognito, or the local accounts file.
pub trait Directory: Send + Sync {
    /// Make the account if it is missing, and give it a temporary password:
    /// its next sign-in must choose a new one.
    fn set_temporary<'a>(
        &'a self,
        username: &'a str,
        name: Option<&'a str>,
        password: &'a str,
    ) -> Fut<'a, Result<(), String>>;

    /// Set the account's password for good (a password link was used).
    fn set_password<'a>(
        &'a self,
        username: &'a str,
        password: &'a str,
    ) -> Fut<'a, Result<(), String>>;
}

/// Cognito's admin API, signed with the server's task role
/// (`cognito-idp:AdminCreateUser`, `cognito-idp:AdminSetUserPassword`).
pub struct CognitoAdmin {
    aws: Arc<Aws>,
    pool_id: String,
}

impl CognitoAdmin {
    pub fn new(aws: Arc<Aws>, pool_id: &str) -> Self {
        Self {
            aws,
            pool_id: pool_id.to_string(),
        }
    }

    async fn call(
        &self,
        target: &str,
        body: serde_json::Value,
    ) -> Result<serde_json::Value, crate::aws::AwsError> {
        let url = format!("https://cognito-idp.{}.amazonaws.com/", self.aws.region());
        let t = format!("AWSCognitoIdentityProviderService.{target}");
        self.aws
            .post_json(
                "cognito-idp",
                &url,
                &[
                    ("content-type", "application/x-amz-json-1.1"),
                    ("x-amz-target", &t),
                ],
                &body,
            )
            .await
    }
}

impl Directory for CognitoAdmin {
    fn set_temporary<'a>(
        &'a self,
        username: &'a str,
        name: Option<&'a str>,
        password: &'a str,
    ) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            let mut attrs = vec![];
            if let Some(n) = name {
                attrs.push(serde_json::json!({ "Name": "name", "Value": n }));
            }
            // SUPPRESS: Cognito sends nothing; our welcome is the only email.
            match self
                .call(
                    "AdminCreateUser",
                    serde_json::json!({
                        "UserPoolId": self.pool_id,
                        "Username": username,
                        "MessageAction": "SUPPRESS",
                        "UserAttributes": attrs,
                    }),
                )
                .await
            {
                Ok(_) => {}
                Err(e) if e.kind == "UsernameExistsException" => {}
                Err(e) => return Err(e.to_string()),
            }
            self.call(
                "AdminSetUserPassword",
                serde_json::json!({
                    "UserPoolId": self.pool_id,
                    "Username": username,
                    "Password": password,
                    "Permanent": false,
                }),
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
        })
    }

    fn set_password<'a>(
        &'a self,
        username: &'a str,
        password: &'a str,
    ) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            self.call(
                "AdminSetUserPassword",
                serde_json::json!({
                    "UserPoolId": self.pool_id,
                    "Username": username,
                    "Password": password,
                    "Permanent": true,
                }),
            )
            .await
            .map(|_| ())
            .map_err(|e| match e.kind.as_str() {
                "InvalidPasswordException" => {
                    "That password is too simple. Use at least 10 characters with a letter and a number.".into()
                }
                _ => e.to_string(),
            })
        })
    }
}

/// The local accounts file (`NAPKIN_AUTH=local`), for develop and tests.
pub struct LocalDirectory(pub Arc<crate::auth::Local>);

impl Directory for LocalDirectory {
    fn set_temporary<'a>(
        &'a self,
        username: &'a str,
        name: Option<&'a str>,
        password: &'a str,
    ) -> Fut<'a, Result<(), String>> {
        Box::pin(async move { self.0.add(username, password, name) })
    }

    fn set_password<'a>(
        &'a self,
        username: &'a str,
        password: &'a str,
    ) -> Fut<'a, Result<(), String>> {
        Box::pin(async move { self.0.set_password(username, password) })
    }
}

// ── the mailer ──────────────────────────────────────────────────────────────

/// One email.
#[derive(Clone, Debug)]
pub struct Mail {
    pub to: String,
    pub subject: String,
    pub text: String,
    pub html: String,
    /// A file to attach: its name and bytes (the guide PDF).
    pub attachment: Option<(String, Vec<u8>)>,
}

pub trait Mailer: Send + Sync {
    fn send<'a>(&'a self, mail: &'a Mail) -> Fut<'a, Result<(), String>>;
    /// What the People page says about email here: "email" (it goes out) or
    /// "outbox" (kept on the server, not sent).
    fn kind(&self) -> &'static str;
}

/// Amazon SES (v2 SendEmail, raw MIME), from `from`.
pub struct Ses {
    aws: Arc<Aws>,
    from: String,
}

impl Ses {
    pub fn new(aws: Arc<Aws>, from: &str) -> Self {
        Self {
            aws,
            from: from.to_string(),
        }
    }
}

impl Mailer for Ses {
    fn send<'a>(&'a self, mail: &'a Mail) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            let raw = mime(&self.from, mail);
            let url = format!(
                "https://email.{}.amazonaws.com/v2/email/outbound-emails",
                self.aws.region()
            );
            self.aws
                .post_json(
                    "ses",
                    &url,
                    &[("content-type", "application/json")],
                    &serde_json::json!({
                        "FromEmailAddress": self.from,
                        "Destination": { "ToAddresses": [mail.to] },
                        "ReplyToAddresses": [self.from],
                        "Content": { "Raw": { "Data": B64.encode(raw) } },
                    }),
                )
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
    }

    fn kind(&self) -> &'static str {
        "email"
    }
}

/// A folder of `.eml` files: on a server with no email set up (develop), the
/// emails are kept here to open and check instead of being sent.
pub struct Outbox {
    dir: PathBuf,
    from: String,
}

impl Outbox {
    pub fn new(dir: PathBuf, from: &str) -> Self {
        Self {
            dir,
            from: from.to_string(),
        }
    }
}

impl Mailer for Outbox {
    fn send<'a>(&'a self, mail: &'a Mail) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
            let name = format!(
                "{}-{}.eml",
                chrono::Utc::now().format("%Y%m%dT%H%M%S"),
                uuid::Uuid::new_v4().simple()
            );
            std::fs::write(self.dir.join(name), mime(&self.from, mail))
                .map_err(|e| e.to_string())?;
            tracing::info!(target: "napkin_web::people", to = %mail.to, subject = %mail.subject, "email kept in the outbox (not sent)");
            Ok(())
        })
    }

    fn kind(&self) -> &'static str {
        "outbox"
    }
}

/// The mails a test has sent.
#[derive(Default)]
pub struct FakeMailer {
    pub sent: Mutex<Vec<Mail>>,
    /// When set, every send fails with this.
    pub fail: Mutex<Option<String>>,
}

impl Mailer for FakeMailer {
    fn send<'a>(&'a self, mail: &'a Mail) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            if let Some(e) = self.fail.lock().unwrap().clone() {
                return Err(e);
            }
            self.sent.lock().unwrap().push(mail.clone());
            Ok(())
        })
    }

    fn kind(&self) -> &'static str {
        "email"
    }
}

/// The directory calls a test made: (call, username, password).
#[derive(Default)]
pub struct FakeDirectory {
    pub calls: Mutex<Vec<(String, String, String)>>,
}

impl Directory for FakeDirectory {
    fn set_temporary<'a>(
        &'a self,
        username: &'a str,
        _name: Option<&'a str>,
        password: &'a str,
    ) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            self.calls
                .lock()
                .unwrap()
                .push(("temporary".into(), username.into(), password.into()));
            Ok(())
        })
    }

    fn set_password<'a>(
        &'a self,
        username: &'a str,
        password: &'a str,
    ) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            self.calls
                .lock()
                .unwrap()
                .push(("password".into(), username.into(), password.into()));
            Ok(())
        })
    }
}

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
const B64URL: base64::engine::GeneralPurpose = base64::engine::general_purpose::URL_SAFE_NO_PAD;

/// A header value, RFC 2047-encoded when it is not plain ASCII.
fn header_text(s: &str) -> String {
    if s.is_ascii() && !s.contains(['\r', '\n']) {
        s.to_string()
    } else {
        format!("=?UTF-8?B?{}?=", B64.encode(s.replace(['\r', '\n'], " ")))
    }
}

/// Base64 in 76-character lines.
fn b64_lines(bytes: &[u8]) -> String {
    let s = B64.encode(bytes);
    s.as_bytes()
        .chunks(76)
        .map(|c| std::str::from_utf8(c).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\r\n")
}

/// The mail as MIME: text and HTML alternatives, and the attachment if any.
pub fn mime(from: &str, mail: &Mail) -> Vec<u8> {
    let b = uuid::Uuid::new_v4().simple().to_string();
    let (mixed, alt) = (format!("mixed-{b}"), format!("alt-{b}"));
    let mut m = String::new();
    m += &format!("From: Napkin Studio <{from}>\r\n");
    m += &format!("Reply-To: {from}\r\n");
    m += &format!("To: {}\r\n", mail.to.replace(['\r', '\n'], ""));
    m += &format!("Subject: {}\r\n", header_text(&mail.subject));
    m += &format!("Date: {}\r\n", chrono::Utc::now().to_rfc2822());
    m += &format!("Message-ID: <{b}@napkin.ie>\r\n");
    m += "MIME-Version: 1.0\r\n";
    m += &format!("Content-Type: multipart/mixed; boundary=\"{mixed}\"\r\n\r\n");
    m += &format!("--{mixed}\r\nContent-Type: multipart/alternative; boundary=\"{alt}\"\r\n\r\n");
    for (kind, body) in [("plain", &mail.text), ("html", &mail.html)] {
        m += &format!(
            "--{alt}\r\nContent-Type: text/{kind}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n",
            b64_lines(body.as_bytes())
        );
    }
    m += &format!("--{alt}--\r\n");
    if let Some((name, bytes)) = &mail.attachment {
        let name = name.replace(['"', '\r', '\n'], "");
        m += &format!(
            "--{mixed}\r\nContent-Type: application/pdf; name=\"{name}\"\r\nContent-Disposition: attachment; filename=\"{name}\"\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n",
            b64_lines(bytes)
        );
    }
    m += &format!("--{mixed}--\r\n");
    m.into_bytes()
}

// ── the wording ─────────────────────────────────────────────────────────────

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn first_name(p: &PersonRec) -> String {
    p.name
        .as_deref()
        .and_then(|n| n.split_whitespace().next())
        .map(String::from)
        .unwrap_or_else(|| "there".into())
}

fn html_page(paragraphs: &[String], button: Option<(&str, &str)>) -> String {
    let mut body = String::new();
    for p in paragraphs {
        body += &format!("<p style=\"margin:0 0 14px\">{p}</p>");
    }
    if let Some((label, href)) = button {
        body += &format!(
            "<p style=\"margin:20px 0\"><a href=\"{}\" style=\"background:#141413;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block;font-weight:600\">{}</a></p>",
            esc(href),
            esc(label)
        );
    }
    format!(
        "<!DOCTYPE html><html><body style=\"margin:0;padding:24px;background:#F6F4F1\"><div style=\"max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px;font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:15px;line-height:1.55;color:#141413\">{body}</div></body></html>"
    )
}

/// The welcome: name, sign-in, how the first sign-in goes, the guide attached.
pub fn welcome_mail(p: &PersonRec, studio_url: &str, guide: Option<Vec<u8>>) -> Mail {
    let name = first_name(p);
    let has_guide = guide.is_some();
    let lines = [
        format!("Hi {name},"),
        "You now have a Napkin Studio account. Here is how to get in:".to_string(),
        format!("1. Go to {studio_url}"),
        format!("2. Type your sign-in name: {}", p.id),
        "3. Leave the password box empty and press Sign in.".to_string(),
        "4. Choose your own password. Nobody at Napkin will ever know it.".to_string(),
    ];
    let mut text = lines.join("\n");
    if has_guide {
        text += "\n\nThe short guide attached shows you around.";
    }
    text += "\n\nForgot your password later? Press \"Forgot your password?\" on the sign-in page.\nAny trouble: just reply to this email.\n\nSai\nNapkin";
    let mut html = vec![
        esc(&lines[0]),
        esc(&lines[1]),
        format!(
            "1. Go to <a href=\"{0}\">{0}</a><br>2. Type your sign-in name: <b>{1}</b><br>3. Leave the password box empty and press <b>Sign in</b>.<br>4. Choose your own password. Nobody at Napkin will ever know it.",
            esc(studio_url),
            esc(&p.id)
        ),
    ];
    if has_guide {
        html.push("The short guide attached shows you around.".into());
    }
    html.push("Forgot your password later? Press <b>Forgot your password?</b> on the sign-in page. Any trouble: just reply to this email.".into());
    html.push("Sai<br>Napkin".into());
    Mail {
        to: p.email.clone().unwrap_or_default(),
        subject: "Welcome to Napkin Studio".into(),
        text,
        html: html_page(&html, Some(("Open Napkin Studio", studio_url))),
        attachment: guide.map(|g| ("Napkin Studio Guide.pdf".to_string(), g)),
    }
}

/// The password link.
pub fn reset_mail(p: &PersonRec, link: &str) -> Mail {
    let name = first_name(p);
    let text = format!(
        "Hi {name},\n\nTo choose a new password for Napkin Studio ({}), open this link:\n\n{link}\n\nIt works once, for the next 30 minutes. If you didn't ask for this, you can ignore this email: your password stays as it is.\n\nSai\nNapkin",
        p.id
    );
    let html = html_page(
        &[
            format!("Hi {},", esc(&name)),
            format!(
                "To choose a new password for Napkin Studio (<b>{}</b>), press the button below.",
                esc(&p.id)
            ),
            "It works once, for the next 30 minutes. If you didn't ask for this, you can ignore this email: your password stays as it is.".into(),
            "Sai<br>Napkin".into(),
        ],
        Some(("Choose a new password", link)),
    );
    Mail {
        to: p.email.clone().unwrap_or_default(),
        subject: "Choose a new Napkin Studio password".into(),
        text,
        html,
        attachment: None,
    }
}

// ── password links ──────────────────────────────────────────────────────────

fn link_mac(key: &[u8], body: &str) -> Vec<u8> {
    let mut m = Hmac::<Sha256>::new_from_slice(key).expect("any key length");
    m.update(b"napkin password link\0");
    m.update(body.as_bytes());
    m.finalize().into_bytes().to_vec()
}

/// A link token: the person, the nonce and the expiry, signed.
pub fn link_token(key: &[u8], id: &str, nonce: &str, expires: u64) -> String {
    let body = B64URL.encode(format!("{id}\n{nonce}\n{expires}"));
    let sig = B64URL.encode(link_mac(key, &body));
    format!("{body}.{sig}")
}

/// The person and nonce a token names, when its signature holds and it has
/// not run out. (Single use is the store's: [`People::use_reset`].)
pub fn read_link_token(key: &[u8], token: &str, now: u64) -> Option<(String, String)> {
    let (body, sig) = token.split_once('.')?;
    let sig = B64URL.decode(sig).ok()?;
    let mut m = Hmac::<Sha256>::new_from_slice(key).ok()?;
    m.update(b"napkin password link\0");
    m.update(body.as_bytes());
    m.verify_slice(&sig).ok()?;
    let plain = String::from_utf8(B64URL.decode(body).ok()?).ok()?;
    let mut parts = plain.split('\n');
    let (id, nonce, expires) = (
        parts.next()?,
        parts.next()?,
        parts.next()?.parse::<u64>().ok()?,
    );
    (expires > now).then(|| (id.to_string(), nonce.to_string()))
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ── the service ─────────────────────────────────────────────────────────────

/// Welcomes and password links for one server.
pub struct Invites {
    pub directory: Arc<dyn Directory>,
    pub mailer: Arc<dyn Mailer>,
    /// The address people open (`NAPKIN_STUDIO_URL`), e.g. https://studio.napkin.ie
    pub studio_url: String,
    /// Signs the password links (from the claim secret).
    link_key: Vec<u8>,
    /// The claim secret: the welcome's temporary password comes from it.
    claim_secret: Vec<u8>,
}

/// What a welcome or a link did.
#[derive(Debug)]
pub enum Sent {
    /// The email went out (or into the outbox).
    Ok(Box<PersonRec>),
    /// The person has no email on file.
    NoEmail,
    /// The account or the email failed; the reason is kept on the person.
    Failed(String),
}

impl Invites {
    pub fn new(
        directory: Arc<dyn Directory>,
        mailer: Arc<dyn Mailer>,
        studio_url: &str,
        claim_secret: &[u8],
    ) -> Self {
        let mut m = Hmac::<Sha256>::new_from_slice(claim_secret).expect("any key length");
        m.update(b"napkin password link key");
        Self {
            directory,
            mailer,
            studio_url: studio_url.trim_end_matches('/').to_string(),
            link_key: m.finalize().into_bytes().to_vec(),
            claim_secret: claim_secret.to_vec(),
        }
    }

    /// Give the person their first-sign-in password, open their claim and
    /// send the welcome. Sending it again does the same (their next sign-in
    /// chooses a password again).
    pub async fn welcome(&self, people: &People, by: &str, id: &str) -> Result<Sent, Refusal> {
        let p = people.active(id).ok_or_else(|| {
            Refusal::NotFound(format!("{id} is not on the list, or is turned off."))
        })?;
        if p.email.is_none() {
            return Ok(Sent::NoEmail);
        }
        let temp = crate::auth::claim_password(&self.claim_secret, &p.id);
        if let Err(e) = self
            .directory
            .set_temporary(&p.id, p.name.as_deref(), &temp)
            .await
        {
            let why = format!("The account could not be set up: {e}");
            people.mailed(by, &p.id, "welcome", Err(why.clone()))?;
            return Ok(Sent::Failed(why));
        }
        let p = people.reopen_claim(by, &p.id, "welcome")?;
        let guide = std::fs::read(people.guide_file()).ok();
        let out = self
            .mailer
            .send(&welcome_mail(&p, &self.studio_url, guide))
            .await;
        let failed = out.as_ref().err().cloned();
        let p = people.mailed(by, &p.id, "welcome", out)?;
        Ok(match failed {
            None => Sent::Ok(Box::new(p)),
            Some(e) => Sent::Failed(e),
        })
    }

    /// Email the person a password link. `by` is the admin, or the person
    /// themself ("Forgot password?").
    pub async fn send_link(&self, people: &People, by: &str, id: &str) -> Result<Sent, Refusal> {
        let p = people.active(id).ok_or_else(|| {
            Refusal::NotFound(format!("{id} is not on the list, or is turned off."))
        })?;
        if p.email.is_none() {
            return Ok(Sent::NoEmail);
        }
        let expires = unix_now() + LINK_SECS;
        let nonce = people.open_reset(by, &p.id, expires)?;
        let link = format!(
            "{}/reset?t={}",
            self.studio_url,
            link_token(&self.link_key, &p.id, &nonce, expires)
        );
        let out = self.mailer.send(&reset_mail(&p, &link)).await;
        let failed = out.as_ref().err().cloned();
        let p = people.mailed(by, &p.id, "password link", out)?;
        Ok(match failed {
            None => Sent::Ok(Box::new(p)),
            Some(e) => Sent::Failed(e),
        })
    }

    /// Whom a link token names, if it is genuine and current (it may still
    /// have been used: [`Self::use_link`] says).
    pub fn link_person(&self, token: &str) -> Option<String> {
        read_link_token(&self.link_key, token, unix_now()).map(|(id, _)| id)
    }

    /// Use a password link: set the new password and spend the link. The
    /// person's username on success, or why not.
    pub async fn use_link(
        &self,
        people: &People,
        token: &str,
        password: &str,
    ) -> Result<String, String> {
        const GONE: &str =
            "This link has expired or was already used. Ask for a new one on the sign-in page.";
        let (id, nonce) = read_link_token(&self.link_key, token, unix_now()).ok_or(GONE)?;
        if let Some(w) = crate::auth::weak_password(password) {
            return Err(w.into());
        }
        // spent before the password is set: a link never works twice, even
        // if two tabs press at once
        match people.use_reset(&id, &nonce) {
            Ok(true) => {}
            Ok(false) => return Err(GONE.into()),
            Err(e) => return Err(format!("{e:?}")),
        }
        self.directory.set_password(&id, password).await?;
        // a password chosen here ends any open first-sign-in claim
        let _ = people.claimed(&id, "password link");
        Ok(id)
    }

    /// What the People page says about email: "email" or "outbox".
    pub fn mail_kind(&self) -> &'static str {
        self.mailer.kind()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_tokens_hold_only_their_own_signature_and_time() {
        let t = link_token(b"k", "ann@acme", "n1", 100);
        assert_eq!(
            read_link_token(b"k", &t, 99),
            Some(("ann@acme".into(), "n1".into()))
        );
        assert_eq!(read_link_token(b"k", &t, 100), None, "run out");
        assert_eq!(read_link_token(b"other", &t, 1), None, "another key");
        let (body, sig) = t.split_once('.').unwrap();
        let forged = format!("{}.{sig}", B64URL.encode("bob@acme\nn1\n100"));
        assert_ne!(forged, format!("{body}.{sig}"));
        assert_eq!(read_link_token(b"k", &forged, 1), None, "another person");
    }

    #[test]
    fn mime_carries_both_bodies_and_the_pdf() {
        let m = Mail {
            to: "ann@example.com".into(),
            subject: "Fáilte".into(),
            text: "hello".into(),
            html: "<p>hello</p>".into(),
            attachment: Some(("guide.pdf".into(), b"%PDF-1.7".to_vec())),
        };
        let raw = String::from_utf8(mime("sai@napkin.ie", &m)).unwrap();
        assert!(raw.contains("From: Napkin Studio <sai@napkin.ie>"));
        assert!(raw.contains("Reply-To: sai@napkin.ie"));
        assert!(raw.contains("Subject: =?UTF-8?B?"));
        assert!(raw.contains("text/plain") && raw.contains("text/html"));
        assert!(raw.contains("filename=\"guide.pdf\""));
        assert!(raw.contains(&B64.encode(b"%PDF-1.7")));
    }

    #[test]
    fn the_welcome_names_the_sign_in_and_never_a_password() {
        let p = PersonRec {
            id: "ann@acme".into(),
            name: Some("Ann <Byrne>".into()),
            email: Some("ann@example.com".into()),
            ..PersonRec::test("ann@acme")
        };
        let m = welcome_mail(&p, "https://studio.napkin.ie", None);
        assert_eq!(m.to, "ann@example.com");
        assert!(m.text.contains("ann@acme") && m.text.contains("Leave the password box empty"));
        assert!(
            !m.text.to_lowercase().contains("napkin-"),
            "no temporary password in the mail"
        );
        assert!(m.html.contains("Hi Ann,"));
        assert!(!m.html.contains("<Byrne>"));
        assert!(m.attachment.is_none());
    }
}
