// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Signed calls to AWS's JSON APIs (features/welcome-invites.clan): Cognito's
//! admin actions and SES. The request is signed with SigV4 by the official
//! signer (`aws-sigv4`) and sent with the reqwest client the server already
//! has. Credentials come from the environment (`AWS_ACCESS_KEY_ID`, …) or, on
//! ECS, from the task role's credentials endpoint, cached until shortly
//! before they run out.

use std::time::{Duration, SystemTime};

use aws_credential_types::Credentials;
use aws_sigv4::http_request::{sign, SignableBody, SignableRequest, SigningSettings};
use aws_sigv4::sign::v4;
use tokio::sync::Mutex;

/// Where ECS serves a task role's credentials (`AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` is the path).
const ECS_HOST: &str = "http://169.254.170.2";
/// Credentials are fetched again this long before they run out.
const REFRESH_EARLY: Duration = Duration::from_secs(5 * 60);

#[derive(Clone)]
struct Held {
    creds: Credentials,
    /// None: from the environment, good for as long as the process runs.
    until: Option<SystemTime>,
}

/// An AWS JSON API client for one region.
pub struct Aws {
    region: String,
    http: reqwest::Client,
    held: Mutex<Option<Held>>,
}

/// Why a call failed: AWS's error type (`UserNotFoundException`, …) and its message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AwsError {
    pub kind: String,
    pub message: String,
}

impl std::fmt::Display for AwsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.kind, self.message)
    }
}

fn err(kind: &str, message: impl Into<String>) -> AwsError {
    AwsError {
        kind: kind.into(),
        message: message.into(),
    }
}

impl Aws {
    pub fn new(region: &str) -> Self {
        Self {
            region: region.to_string(),
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .build()
                .unwrap_or_default(),
            held: Mutex::new(None),
        }
    }

    pub fn region(&self) -> &str {
        &self.region
    }

    async fn credentials(&self) -> Result<Credentials, AwsError> {
        let mut held = self.held.lock().await;
        if let Some(h) = held.as_ref() {
            let fresh = h
                .until
                .map_or(true, |u| SystemTime::now() + REFRESH_EARLY < u);
            if fresh {
                return Ok(h.creds.clone());
            }
        }
        let got = self.fetch_credentials().await?;
        *held = Some(got.clone());
        Ok(got.creds)
    }

    async fn fetch_credentials(&self) -> Result<Held, AwsError> {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        if let (Some(id), Some(secret)) = (var("AWS_ACCESS_KEY_ID"), var("AWS_SECRET_ACCESS_KEY")) {
            return Ok(Held {
                creds: Credentials::new(id, secret, var("AWS_SESSION_TOKEN"), None, "env"),
                until: None,
            });
        }
        let url = match (
            var("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI"),
            var("AWS_CONTAINER_CREDENTIALS_FULL_URI"),
        ) {
            (Some(rel), _) => format!("{ECS_HOST}{rel}"),
            (None, Some(full)) => full,
            (None, None) => {
                return Err(err(
                    "NoCredentials",
                    "no AWS credentials: set AWS_ACCESS_KEY_ID or run with a task role",
                ))
            }
        };
        let mut req = self.http.get(&url);
        if let Some(t) = var("AWS_CONTAINER_AUTHORIZATION_TOKEN") {
            req = req.header("Authorization", t);
        }
        let v: serde_json::Value = req
            .send()
            .await
            .map_err(|e| err("NoCredentials", e.to_string()))?
            .json()
            .await
            .map_err(|e| err("NoCredentials", e.to_string()))?;
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(String::from);
        let (Some(id), Some(secret)) = (s("AccessKeyId"), s("SecretAccessKey")) else {
            return Err(err(
                "NoCredentials",
                "the credentials endpoint gave no keys",
            ));
        };
        let until = s("Expiration")
            .and_then(|e| chrono::DateTime::parse_from_rfc3339(&e).ok())
            .map(|d| SystemTime::UNIX_EPOCH + Duration::from_secs(d.timestamp().max(0) as u64));
        Ok(Held {
            creds: Credentials::new(id, secret, s("Token"), until, "ecs"),
            until,
        })
    }

    /// POST a JSON body to `url`, signed for `service`, with the extra
    /// `headers` (an `X-Amz-Target`, a content type). The answer's JSON, or
    /// AWS's error.
    pub async fn post_json(
        &self,
        service: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: &serde_json::Value,
    ) -> Result<serde_json::Value, AwsError> {
        let bytes = serde_json::to_vec(body).map_err(|e| err("Body", e.to_string()))?;
        let creds = self.credentials().await?;
        let identity = creds.into();
        let params = v4::SigningParams::builder()
            .identity(&identity)
            .region(&self.region)
            .name(service)
            .time(SystemTime::now())
            .settings(SigningSettings::default())
            .build()
            .map_err(|e| err("Signing", e.to_string()))?
            .into();
        let host = url
            .split("://")
            .nth(1)
            .and_then(|r| r.split('/').next())
            .unwrap_or_default()
            .to_string();
        let mut all: Vec<(&str, &str)> = headers.to_vec();
        all.push(("host", &host));
        let signable = SignableRequest::new(
            "POST",
            url,
            all.iter().copied(),
            SignableBody::Bytes(&bytes),
        )
        .map_err(|e| err("Signing", e.to_string()))?;
        let (instructions, _) = sign(signable, &params)
            .map_err(|e| err("Signing", e.to_string()))?
            .into_parts();
        let mut req = self.http.post(url).body(bytes);
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        for (k, v) in instructions.headers() {
            req = req.header(k, v);
        }
        let r = req
            .send()
            .await
            .map_err(|e| err("Network", e.to_string()))?;
        let ok = r.status().is_success();
        let v: serde_json::Value = r.json().await.unwrap_or(serde_json::Value::Null);
        if ok {
            return Ok(v);
        }
        // Cognito names the error in `__type`, SES in `__type` or the header; keep the short name.
        let kind = v
            .get("__type")
            .and_then(|t| t.as_str())
            .map(|t| t.rsplit('#').next().unwrap_or(t).to_string())
            .unwrap_or_else(|| "Error".into());
        let message = v
            .get("message")
            .or_else(|| v.get("Message"))
            .and_then(|m| m.as_str())
            .unwrap_or("")
            .to_string();
        Err(AwsError { kind, message })
    }
}
