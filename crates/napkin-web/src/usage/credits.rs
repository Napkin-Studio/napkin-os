// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Nap Credits (features/nap-credits.clan): one wallet per person (a seat),
//! filled by an admin or by a card payment, emptied by every AI job.
//!
//! Two numbers decide everything, and an admin changes them in the app with no
//! deploy:
//!
//! - **cost in**, `usd_per_credit`: how many US dollars of our cost make one
//!   credit. A job that cost us $1.20 at $0.10 a credit takes 12 credits.
//! - **cost out**, `eur_per_credit`: what one credit sells for, before VAT.
//!
//! Both are a dated history. A job is charged at the rates in force when it
//! started, so a change never rewrites the past; job lines keep their dollars,
//! so credits can always be worked out again.
//!
//! On the data volume, beside the spend record (`<data>/_usage`):
//!
//! ```text
//! credits/settings.json     the rates (history), the recharge packs, VAT
//! credits/additions.jsonl   one line per credit addition: admin, card or a removal
//! credits/changes.jsonl     one line per settings change: when, who, what
//! ```
//!
//! A person has a wallet once anything has been added to it. From then on the
//! wallet alone decides whether they may start new work: at zero, nothing new
//! starts and running work finishes. Admins and Napkin are counted, never
//! stopped. People without a wallet keep their agency's dollar cap, as before.
//! People see credits only; money is for admins, apart from the pack prices a
//! person pays.

use std::collections::HashSet;

use super::*;

/// The share of a wallet's latest addition under which it is called low.
pub const LOW_CREDITS: f64 = 100.0;
/// The most credits one addition may move (a typo is not a pack).
pub const MAX_CREDITS: f64 = 1_000_000.0;
/// How many packs a person can choose from.
pub const MAX_PACKS: usize = 8;

fn credits_round(c: f64) -> f64 {
    (c * 100.0).round() / 100.0
}

fn cents(eur: f64) -> f64 {
    (eur * 100.0).round() / 100.0
}

/// One period of the two rates.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Rate {
    /// Unix seconds it applies from (jobs started at or after it).
    pub from: u64,
    pub usd_per_credit: f64,
    pub eur_per_credit: f64,
    pub by: String,
}

/// A recharge pack: credits, and a fixed price before VAT or none (then it
/// costs its credits × cost out, so it follows the rate).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Pack {
    pub id: String,
    pub credits: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eur: Option<f64>,
    #[serde(default)]
    pub label: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Settings {
    pub rates: Vec<Rate>,
    pub packs: Vec<Pack>,
    /// VAT in percent (Ireland's standard rate by default).
    pub vat_percent: f64,
    /// Whether pack prices already include VAT. False: VAT is added at checkout.
    #[serde(default)]
    pub prices_include_vat: bool,
    /// US dollars per euro, only to show the admin the margin.
    pub usd_per_eur: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            rates: vec![Rate {
                from: 0,
                usd_per_credit: 0.10,
                eur_per_credit: 0.15,
                by: "default".into(),
            }],
            packs: vec![
                Pack {
                    id: "pitch".into(),
                    credits: 300,
                    eur: None,
                    label: "One pitch".into(),
                },
                Pack {
                    id: "pilot".into(),
                    credits: 750,
                    eur: Some(99.0),
                    label: "Pilot pack".into(),
                },
                Pack {
                    id: "team".into(),
                    credits: 2000,
                    eur: None,
                    label: "Team size".into(),
                },
            ],
            vat_percent: 23.0,
            prices_include_vat: false,
            usd_per_eur: 1.0733,
        }
    }
}

impl Settings {
    /// The rates in force at `t`.
    pub fn rate_at(&self, t: u64) -> &Rate {
        self.rates
            .iter()
            .rev()
            .find(|r| r.from <= t)
            .or_else(|| self.rates.first())
            .expect("settings always hold a rate")
    }

    pub fn rate_now(&self) -> &Rate {
        self.rate_at(now())
    }

    /// A pack's price: (before VAT, VAT, total), in euros, to the cent.
    pub fn price(&self, pack: &Pack) -> (f64, f64, f64) {
        let stated = pack
            .eur
            .unwrap_or_else(|| f64::from(pack.credits) * self.rate_now().eur_per_credit);
        let v = self.vat_percent / 100.0;
        if self.prices_include_vat {
            let total = cents(stated);
            let net = cents(total / (1.0 + v));
            (net, cents(total - net), total)
        } else {
            let net = cents(stated);
            let vat = cents(net * v);
            (net, vat, cents(net + vat))
        }
    }

    pub fn pack(&self, id: &str) -> Option<&Pack> {
        self.packs.iter().find(|p| p.id == id)
    }
}

/// One credit addition (negative: a removal, e.g. after a refund).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Addition {
    pub at: u64,
    pub person: String,
    pub credits: f64,
    /// What was charged before VAT (zero for a gift or a removal).
    #[serde(default)]
    pub eur: f64,
    #[serde(default)]
    pub vat_eur: f64,
    /// `admin` or `card`.
    pub kind: String,
    pub by: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stripe_session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stripe_payment: Option<String>,
}

#[derive(Default)]
pub(super) struct Book {
    settings: Settings,
    additions: Vec<Addition>,
    /// Stripe Checkout sessions already credited.
    sessions: HashSet<String>,
}

impl Book {
    pub(super) fn load(dir: &Path) -> Result<Self, String> {
        let cdir = dir.join("credits");
        let settings = match std::fs::read(cdir.join("settings.json")) {
            Ok(b) => serde_json::from_slice::<Settings>(&b)
                .map_err(|e| format!("cannot read {}/settings.json: {e}", cdir.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
            Err(e) => return Err(format!("cannot read {}/settings.json: {e}", cdir.display())),
        };
        if settings.rates.is_empty() {
            return Err(format!("{}/settings.json holds no rate", cdir.display()));
        }
        let mut additions = Vec::new();
        if let Ok(text) = std::fs::read_to_string(cdir.join("additions.jsonl")) {
            for line in text.lines().filter(|l| !l.trim().is_empty()) {
                match serde_json::from_str::<Addition>(line) {
                    Ok(a) => additions.push(a),
                    Err(e) => {
                        tracing::error!(target: "napkin_web::credits", error = %e, "a credit line could not be read")
                    }
                }
            }
        }
        let sessions = additions
            .iter()
            .filter_map(|a| a.stripe_session.clone())
            .collect();
        Ok(Self {
            settings,
            additions,
            sessions,
        })
    }
}

/// A person's wallet, as they see it: credits only.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Wallet {
    pub balance: f64,
    pub added: f64,
    pub used: f64,
    /// Under [`LOW_CREDITS`] and above zero.
    pub low: bool,
    /// At or under zero: nothing new starts (unless exempt).
    pub out: bool,
    /// Counted but never stopped (an admin or Napkin).
    pub exempt: bool,
}

/// One job of a person's, as they see it.
#[derive(Clone, Debug, Serialize)]
pub struct WalletJob {
    pub at: u64,
    pub task: String,
    pub credits: f64,
}

/// One person's row for the admin.
#[derive(Clone, Debug, Serialize)]
pub struct PersonRow {
    pub person: String,
    pub agency: String,
    pub has_wallet: bool,
    pub balance: f64,
    pub added: f64,
    pub used: f64,
    pub used_month: f64,
    /// Charged before VAT, all time.
    pub eur_charged: f64,
    /// Our cost this month, in dollars.
    pub usd_month: f64,
    /// What the month's credits sell for at the rates they were used under.
    pub eur_value_month: f64,
    pub exempt: bool,
}

fn valid_person(p: &str) -> bool {
    p.len() <= 128
        && agency_of(p).is_some_and(valid_agency)
        && p.split_once('@').is_some_and(|(u, _)| !u.is_empty())
        && p.chars()
            .all(|c| c.is_ascii_alphanumeric() || "@._-+".contains(c))
}

impl Usage {
    fn credits_dir(&self) -> PathBuf {
        self.dir.join("credits")
    }

    /// The settings now (rates, packs, VAT).
    pub fn credit_settings(&self) -> Settings {
        let st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        st.book.settings.clone()
    }

    fn save_settings(&self, s: &Settings) -> std::io::Result<()> {
        let dir = self.credits_dir();
        std::fs::create_dir_all(&dir)?;
        let tmp = dir.join(format!(
            "settings.json.{}.tmp",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::write(&tmp, serde_json::to_vec_pretty(s)?)?;
        std::fs::rename(tmp, dir.join("settings.json"))
    }

    fn credit_log(&self, by: &str, what: serde_json::Value) {
        let line = json!({ "at": now_iso(), "by": by, "what": what });
        let r = std::fs::create_dir_all(self.credits_dir())
            .and_then(|_| {
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(self.credits_dir().join("changes.jsonl"))
            })
            .and_then(|mut f| writeln!(f, "{line}"));
        if let Err(e) = r {
            tracing::error!(target: "napkin_web::credits", error = %e, "the credits change log could not be written");
        }
    }

    fn settings_change(
        &self,
        by: &str,
        what: serde_json::Value,
        f: impl FnOnce(&mut Settings),
    ) -> Result<Settings, String> {
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let mut next = st.book.settings.clone();
        f(&mut next);
        self.save_settings(&next)
            .map_err(|e| format!("The settings could not be saved: {e}"))?;
        st.book.settings = next.clone();
        drop(st);
        self.credit_log(by, what);
        Ok(next)
    }

    /// New rates, for jobs that start from now. `usd_per_eur`, when given, only
    /// changes the margin the admin is shown.
    pub fn set_rates(
        &self,
        by: &str,
        usd_per_credit: f64,
        eur_per_credit: f64,
        usd_per_eur: Option<f64>,
    ) -> Result<Settings, String> {
        if !usd_per_credit.is_finite() || !(0.001..=10.0).contains(&usd_per_credit) {
            return Err("Cost in must be between $0.001 and $10 a credit.".into());
        }
        if !eur_per_credit.is_finite() || !(0.001..=100.0).contains(&eur_per_credit) {
            return Err("Cost out must be between €0.001 and €100 a credit.".into());
        }
        if let Some(fx) = usd_per_eur {
            if !fx.is_finite() || !(0.2..=5.0).contains(&fx) {
                return Err("The exchange rate must be between 0.2 and 5 dollars a euro.".into());
            }
        }
        let t = now();
        self.settings_change(
            by,
            json!({ "rates": { "usd_per_credit": usd_per_credit, "eur_per_credit": eur_per_credit, "usd_per_eur": usd_per_eur } }),
            |s| {
                // Two changes in one second: the later one wins.
                s.rates.retain(|r| r.from != t);
                s.rates.push(Rate { from: t, usd_per_credit, eur_per_credit, by: by.to_string() });
                if let Some(fx) = usd_per_eur {
                    s.usd_per_eur = fx;
                }
            },
        )
    }

    /// The recharge packs and how VAT applies to them.
    pub fn set_packs(
        &self,
        by: &str,
        packs: Vec<Pack>,
        vat_percent: f64,
        prices_include_vat: bool,
    ) -> Result<Settings, String> {
        if packs.is_empty() || packs.len() > MAX_PACKS {
            return Err(format!("Offer between 1 and {MAX_PACKS} packs."));
        }
        let mut ids = HashSet::new();
        for p in &packs {
            if p.id.is_empty()
                || p.id.len() > 32
                || !p.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            {
                return Err("A pack's id is letters, digits and dashes.".into());
            }
            if !ids.insert(p.id.clone()) {
                return Err(format!("Two packs are called {}.", p.id));
            }
            if p.credits == 0 || f64::from(p.credits) > MAX_CREDITS {
                return Err("A pack holds between 1 and 1,000,000 credits.".into());
            }
            if let Some(e) = p.eur {
                if !e.is_finite() || !(0.5..=MAX_USD).contains(&e) {
                    return Err("A fixed pack price is between €0.50 and €100,000.".into());
                }
            }
            if p.label.len() > 40 {
                return Err("A pack's name is at most 40 characters.".into());
            }
        }
        if !vat_percent.is_finite() || !(0.0..=50.0).contains(&vat_percent) {
            return Err("VAT must be between 0% and 50%.".into());
        }
        self.settings_change(
            by,
            json!({ "packs": packs, "vat_percent": vat_percent, "prices_include_vat": prices_include_vat }),
            |s| {
                s.packs = packs.clone();
                s.vat_percent = vat_percent;
                s.prices_include_vat = prices_include_vat;
            },
        )
    }

    fn append_addition(&self, st: &mut St, a: Addition) -> Result<(), String> {
        let dir = self.credits_dir();
        std::fs::create_dir_all(&dir)
            .and_then(|_| {
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(dir.join("additions.jsonl"))
            })
            .and_then(|mut f| writeln!(f, "{}", json!(a)))
            .map_err(|e| format!("The credits could not be saved: {e}"))?;
        if let Some(s) = &a.stripe_session {
            st.book.sessions.insert(s.clone());
        }
        st.book.additions.push(a);
        Ok(())
    }

    /// An admin adds credits to a person's seat (negative: removes them).
    /// `eur` is what was charged before VAT (zero for a gift).
    pub fn add_credits(
        &self,
        by: &str,
        person: &str,
        credits: f64,
        eur: f64,
        note: &str,
    ) -> Result<Wallet, String> {
        if !valid_person(person) {
            return Err("Name a person as user@agency.".into());
        }
        if !credits.is_finite() || credits == 0.0 || credits.abs() > MAX_CREDITS {
            return Err(
                "Add between 1 and 1,000,000 credits (a minus number removes them).".into(),
            );
        }
        if !eur.is_finite() || !(0.0..=MAX_USD).contains(&eur) {
            return Err("The amount charged is between €0 and €100,000.".into());
        }
        if note.len() > 200 {
            return Err("A note is at most 200 characters.".into());
        }
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let a = Addition {
            at: now(),
            person: person.to_string(),
            credits: credits_round(credits),
            eur: cents(eur),
            vat_eur: 0.0,
            kind: "admin".into(),
            by: by.to_string(),
            note: note.trim().to_string(),
            stripe_session: None,
            stripe_payment: None,
        };
        self.append_addition(&mut st, a)?;
        drop(st);
        self.credit_log(
            by,
            json!({ "add": { "person": person, "credits": credits, "eur": eur } }),
        );
        Ok(self.wallet(person).expect("a wallet after an addition"))
    }

    /// A card payment Stripe confirmed: credits once per Checkout session.
    /// False when this session was already credited.
    pub fn card_paid(
        &self,
        session: &str,
        payment: Option<&str>,
        person: &str,
        credits: f64,
        eur: f64,
        vat_eur: f64,
    ) -> Result<bool, String> {
        if !valid_person(person) || !credits.is_finite() || credits <= 0.0 || credits > MAX_CREDITS
        {
            return Err(format!(
                "a card payment for {person:?} ({credits} credits) was not credited"
            ));
        }
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if st.book.sessions.contains(session) {
            return Ok(false);
        }
        let a = Addition {
            at: now(),
            person: person.to_string(),
            credits: credits_round(credits),
            eur: cents(eur),
            vat_eur: cents(vat_eur),
            kind: "card".into(),
            by: person.to_string(),
            note: String::new(),
            stripe_session: Some(session.to_string()),
            stripe_payment: payment.map(str::to_string),
        };
        self.append_addition(&mut st, a)?;
        Ok(true)
    }

    /// Every job line of a person, all months (their agency's files).
    fn person_lines(&self, st: &mut St, person: &str) -> Vec<JobLine> {
        let Some(agency) = agency_of(person).map(str::to_string) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for m in self.months() {
            let month = self.month(st, &m, &agency);
            out.extend(month.jobs.values().filter(|l| l.person == person).cloned());
        }
        out
    }

    /// The credits a line takes, at the rate in force when its job started.
    fn line_credits(s: &Settings, l: &JobLine) -> f64 {
        l.usd / s.rate_at(l.started.unwrap_or(l.at)).usd_per_credit
    }

    fn wallet_in(&self, st: &mut St, person: &str) -> Option<Wallet> {
        let added: f64 = st
            .book
            .additions
            .iter()
            .filter(|a| a.person == person)
            .map(|a| a.credits)
            .sum();
        let has = st.book.additions.iter().any(|a| a.person == person);
        if !has {
            return None;
        }
        let lines = self.person_lines(st, person);
        let used: f64 = lines
            .iter()
            .map(|l| Self::line_credits(&st.book.settings, l))
            .sum();
        let balance = added - used;
        Some(Wallet {
            balance: credits_round(balance),
            added: credits_round(added),
            used: credits_round(used),
            low: balance > 0.0 && balance < LOW_CREDITS,
            out: balance <= 0.0,
            exempt: exempt(person),
        })
    }

    /// A person's wallet; `None` until anything has been added to it.
    pub fn wallet(&self, person: &str) -> Option<Wallet> {
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.wallet_in(&mut st, person)
    }

    /// A person's newest jobs with the credits each took.
    pub fn wallet_jobs(&self, person: &str, max: usize) -> Vec<WalletJob> {
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let mut lines = self.person_lines(&mut st, person);
        lines.sort_by_key(|l| std::cmp::Reverse(l.started.unwrap_or(l.at)));
        lines
            .into_iter()
            .filter(|l| l.usd > 0.0)
            .take(max)
            .map(|l| WalletJob {
                at: l.started.unwrap_or(l.at),
                task: if l.task.is_empty() {
                    "other".into()
                } else {
                    l.task.clone()
                },
                credits: credits_round(Self::line_credits(&st.book.settings, &l)),
            })
            .collect()
    }

    /// A person's credit additions, newest first.
    pub fn additions_of(&self, person: &str) -> Vec<Addition> {
        let st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let mut v: Vec<_> = st
            .book
            .additions
            .iter()
            .filter(|a| a.person == person)
            .cloned()
            .collect();
        v.reverse();
        v
    }

    /// Every person with a wallet or with spend in `month`, for the admin.
    pub fn credits_report(&self, month: &str) -> Vec<PersonRow> {
        let agencies: Vec<String> = std::fs::read_dir(self.dir.join(month))
            .map(|rd| {
                rd.flatten()
                    .filter_map(|e| {
                        e.file_name()
                            .to_str()?
                            .strip_suffix(".jsonl")
                            .map(str::to_string)
                    })
                    .filter(|a| valid_agency(a))
                    .collect()
            })
            .unwrap_or_default();
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let mut people: Vec<String> = st.book.additions.iter().map(|a| a.person.clone()).collect();
        for a in &agencies {
            let m = self.month(&mut st, month, a);
            people.extend(m.jobs.values().map(|l| l.person.clone()));
        }
        people.sort();
        people.dedup();
        people
            .into_iter()
            .filter(|p| valid_person(p))
            .map(|person| {
                let agency = agency_of(&person).unwrap_or_default().to_string();
                let w = self.wallet_in(&mut st, &person);
                let settings = st.book.settings.clone();
                let lines_month: Vec<JobLine> = self
                    .month(&mut st, month, &agency)
                    .jobs
                    .values()
                    .filter(|l| l.person == person)
                    .cloned()
                    .collect();
                let used_month: f64 = lines_month
                    .iter()
                    .map(|l| Self::line_credits(&settings, l))
                    .sum();
                let eur_value_month: f64 = lines_month
                    .iter()
                    .map(|l| {
                        Self::line_credits(&settings, l)
                            * settings.rate_at(l.started.unwrap_or(l.at)).eur_per_credit
                    })
                    .sum();
                let usd_month: f64 = lines_month.iter().map(|l| l.usd).sum();
                let eur_charged: f64 = st
                    .book
                    .additions
                    .iter()
                    .filter(|a| a.person == person)
                    .map(|a| a.eur)
                    .sum();
                PersonRow {
                    has_wallet: w.is_some(),
                    balance: w.as_ref().map_or(0.0, |w| w.balance),
                    added: w.as_ref().map_or(0.0, |w| w.added),
                    used: w.as_ref().map_or(0.0, |w| w.used),
                    used_month: credits_round(used_month),
                    eur_charged: cents(eur_charged),
                    usd_month: round(usd_month),
                    eur_value_month: cents(eur_value_month),
                    exempt: exempt(&person),
                    person,
                    agency,
                }
            })
            .collect()
    }

    /// The credits changes and additions, newest first, for the admin.
    pub fn credit_changes(&self, max: usize) -> Vec<serde_json::Value> {
        std::fs::read_to_string(self.credits_dir().join("changes.jsonl"))
            .map(|t| {
                let mut v: Vec<serde_json::Value> = t
                    .lines()
                    .filter_map(|l| serde_json::from_str(l).ok())
                    .collect();
                v.reverse();
                v.truncate(max);
                v
            })
            .unwrap_or_default()
    }

    /// A Production job seen by the web's relay proxy (features/nap-credits.clan).
    ///
    /// `started`: the response to `POST /jobs`, so `person` started it; a
    /// zero line names them as the job's payer. Otherwise a read: once the
    /// job is over, its cost (the provider's confirmed figure, else what was
    /// reserved, plus its agents' calls) is charged to whoever started it,
    /// whoever read it. Each job counts once at its highest figure.
    pub fn record_production(&self, person: &str, job: &serde_json::Value, started: bool) {
        let Some(id) = job.get("jobId").and_then(|v| v.as_str()) else {
            return;
        };
        let Some(agency) = agency_of(person).map(str::to_string) else {
            return;
        };
        if id.is_empty() || id.len() > 100 {
            return;
        }
        let key = format!("production:{id}");
        let op = job.get("op").and_then(|v| v.as_str()).unwrap_or("job");
        let task = format!("production:{}", &op[..op.len().min(40)]);
        let t = now();
        let created = job
            .get("createdAt")
            .and_then(|v| v.as_str())
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.timestamp().max(0) as u64)
            .unwrap_or(t)
            .min(t);
        if started {
            let line = JobLine {
                job: key,
                person: person.to_string(),
                task,
                usd: 0.0,
                at: t,
                started: Some(created),
                source: Some("production".into()),
            };
            self.record(&agency, line, created);
            return;
        }
        let state = job.get("state").and_then(|v| v.as_str()).unwrap_or("");
        if !matches!(state, "completed" | "failed" | "cancelled") {
            return;
        }
        let Some(cost) = job.get("cost") else { return };
        let base = cost
            .get("confirmed")
            .and_then(|v| v.as_f64())
            .or_else(|| cost.get("reserved").and_then(|v| v.as_f64()))
            .unwrap_or(0.0);
        let usd = base + cost.get("agentUsd").and_then(|v| v.as_f64()).unwrap_or(0.0);
        // NaN or nothing spent: nothing to charge.
        if usd.is_nan() || usd <= 0.0 {
            return;
        }
        let payer = {
            let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
            let month = month_of(created);
            self.month(&mut st, &month, &agency)
                .jobs
                .get(&key)
                .map(|l| l.person.clone())
        };
        let Some(payer) = payer else {
            // Started before this build, or on another server: nobody to charge.
            tracing::warn!(target: "napkin_web::credits", job = %id, "a Production job ended with no recorded starter; not charged");
            return;
        };
        let line = JobLine {
            job: key,
            person: payer,
            task,
            usd,
            at: t,
            started: Some(created),
            source: Some("production".into()),
        };
        self.record(&agency, line, created);
    }
}

// ── Routes ──────────────────────────────────────────────────────────────────

pub(super) fn routes() -> Router<Arc<AppCtx>> {
    Router::new()
        .route("/credits", get(mine))
        .route("/credits/packs", get(packs))
        .route("/credits/checkout", post(checkout))
        .route("/stripe/webhook", post(webhook))
        .route("/admin/credits", get(admin_credits))
        .route("/admin/credits/rates", put(put_rates))
        .route("/admin/credits/packs", put(put_packs))
        .route("/admin/credits/person/{person}", get(admin_person))
        .route("/admin/credits/person/{person}/add", post(admin_add))
}

fn person_of(who: &Who) -> Option<String> {
    who.as_ref().map(|Extension(a)| a.username.clone())
}

/// A pack as a person sees it: credits and what they will pay.
fn pack_view(s: &Settings, p: &Pack) -> serde_json::Value {
    let (net, vat, total) = s.price(p);
    json!({ "id": p.id, "label": p.label, "credits": p.credits, "eur": net, "vat_eur": vat, "total_eur": total, "fixed": p.eur.is_some() })
}

/// Everyone: their own balance and newest jobs, in credits.
async fn mine(u: U, who: Who) -> Response {
    let Some(u) = u.0.usage.clone() else {
        return off();
    };
    let Some(person) = person_of(&who) else {
        return answer(StatusCode::UNAUTHORIZED, "Sign in first.");
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        let wallet = u.wallet(&person);
        let jobs = if wallet.is_some() {
            u.wallet_jobs(&person, 50)
        } else {
            Vec::new()
        };
        Json(json!({ "wallet": wallet, "jobs": jobs, "low_credits": LOW_CREDITS, "ask": ASK }))
            .into_response()
    })
    .await
}

/// Everyone: the packs on offer, and whether card payment is set up here.
async fn packs(ctx: U, who: Who) -> Response {
    let Some(u) = ctx.0.usage.clone() else {
        return off();
    };
    if person_of(&who).is_none() {
        return answer(StatusCode::UNAUTHORIZED, "Sign in first.");
    }
    let s = u.credit_settings();
    let list: Vec<_> = s.packs.iter().map(|p| pack_view(&s, p)).collect();
    Json(json!({
        "packs": list,
        "vat_percent": s.vat_percent,
        "prices_include_vat": s.prices_include_vat,
        "cards": ctx.0.stripe.is_some(),
        "ask": ASK,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct CheckoutBody {
    pack: String,
}

/// A person buys a pack for their own seat: the price comes from the pack and
/// today's rate, never from the browser. Answers Stripe's page to open.
async fn checkout(ctx: U, who: Who, Json(b): Json<CheckoutBody>) -> Response {
    let Some(u) = ctx.0.usage.clone() else {
        return off();
    };
    let Some(person) = person_of(&who) else {
        return answer(StatusCode::UNAUTHORIZED, "Sign in first.");
    };
    if !valid_person(&person) {
        return answer(
            StatusCode::FORBIDDEN,
            "Only a person in an agency can buy credits.",
        );
    }
    let Some(stripe) = ctx.0.stripe.clone() else {
        return answer(
            StatusCode::SERVICE_UNAVAILABLE,
            &format!("Card payments are not set up yet. To get more credits, ask {ASK}."),
        );
    };
    let s = u.credit_settings();
    let Some(pack) = s.pack(&b.pack).cloned() else {
        return answer(StatusCode::BAD_REQUEST, "There is no such pack.");
    };
    let (net, vat, total) = s.price(&pack);
    let order = crate::stripe::Order {
        person: person.clone(),
        pack: pack.id.clone(),
        credits: pack.credits,
        net_eur: net,
        vat_eur: vat,
        total_eur: total,
        eur_per_credit: s.rate_now().eur_per_credit,
    };
    match stripe.checkout(&order).await {
        Ok(url) => {
            tracing::info!(target: "napkin_web::credits", person = %person, pack = %pack.id, total, "a card checkout opened");
            Json(json!({ "ok": true, "url": url })).into_response()
        }
        Err(e) => {
            tracing::error!(target: "napkin_web::credits", error = %e, "Stripe refused a checkout");
            answer(
                StatusCode::BAD_GATEWAY,
                &format!("The card payment page could not be opened. Try again in a minute, or ask {ASK}."),
            )
        }
    }
}

/// Stripe's word that a payment went through. No session: Stripe's signature
/// is the only proof, and the credits come only from here.
async fn webhook(ctx: U, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    let (Some(u), Some(stripe)) = (ctx.0.usage.clone(), ctx.0.stripe.clone()) else {
        return answer(StatusCode::NOT_FOUND, "Card payments are not set up here.");
    };
    let sig = headers
        .get("stripe-signature")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let paid = match stripe.verify(&body, sig, now()) {
        Ok(Some(p)) => p,
        Ok(None) => return Json(json!({ "ok": true, "ignored": true })).into_response(),
        Err(e) => {
            tracing::warn!(target: "napkin_web::credits", error = %e, "a Stripe webhook was refused");
            return answer(StatusCode::BAD_REQUEST, "bad signature");
        }
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        match u.card_paid(&paid.session, paid.payment.as_deref(), &paid.person, f64::from(paid.credits), paid.net_eur, paid.vat_eur) {
            Ok(added) => {
                tracing::info!(target: "napkin_web::credits", person = %paid.person, credits = paid.credits, added, "a card payment");
                Json(json!({ "ok": true, "added": added })).into_response()
            }
            Err(e) => {
                tracing::error!(target: "napkin_web::credits", error = %e, "a paid Stripe session could not be credited");
                // 500: Stripe tries again later.
                answer(StatusCode::INTERNAL_SERVER_ERROR, "not credited")
            }
        }
    })
    .await
}

async fn admin_credits(ctx: U, who: Who, Query(q): Query<MonthQ>) -> Response {
    if let Err(r) = admin_of(&who) {
        return r;
    }
    let Some(u) = ctx.0.usage.clone() else {
        return off();
    };
    let month = q.month.unwrap_or_else(|| month_of(now()));
    if !valid_month(&month) {
        return answer(StatusCode::BAD_REQUEST, "A month is written YYYY-MM.");
    }
    let cards = ctx.0.stripe.is_some();
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        let s = u.credit_settings();
        let packs: Vec<_> = s.packs.iter().map(|p| pack_view(&s, p)).collect();
        let mut months = u.months();
        let this = month_of(now());
        if !months.contains(&this) {
            months.insert(0, this.clone());
        }
        Json(json!({
            "month": month,
            "current": this,
            "months": months,
            "settings": s,
            "rate": s.rate_now(),
            "pack_prices": packs,
            "people": u.credits_report(&month),
            "changes": u.credit_changes(50),
            "cards": cards,
            "low_credits": LOW_CREDITS,
        }))
        .into_response()
    })
    .await
}

#[derive(Deserialize)]
struct RatesBody {
    usd_per_credit: f64,
    eur_per_credit: f64,
    #[serde(default)]
    usd_per_eur: Option<f64>,
}

async fn put_rates(ctx: U, who: Who, Json(b): Json<RatesBody>) -> Response {
    let by = match admin_of(&who) {
        Ok(b) => b,
        Err(r) => return r,
    };
    let Some(u) = ctx.0.usage.clone() else {
        return off();
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        match u.set_rates(&by, b.usd_per_credit, b.eur_per_credit, b.usd_per_eur) {
            Ok(s) => Json(json!({ "ok": true, "settings": s })).into_response(),
            Err(e) => answer(StatusCode::BAD_REQUEST, &e),
        }
    })
    .await
}

#[derive(Deserialize)]
struct PacksBody {
    packs: Vec<Pack>,
    vat_percent: f64,
    #[serde(default)]
    prices_include_vat: bool,
}

async fn put_packs(ctx: U, who: Who, Json(b): Json<PacksBody>) -> Response {
    let by = match admin_of(&who) {
        Ok(b) => b,
        Err(r) => return r,
    };
    let Some(u) = ctx.0.usage.clone() else {
        return off();
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        match u.set_packs(&by, b.packs, b.vat_percent, b.prices_include_vat) {
            Ok(s) => Json(json!({ "ok": true, "settings": s })).into_response(),
            Err(e) => answer(StatusCode::BAD_REQUEST, &e),
        }
    })
    .await
}

async fn admin_person(ctx: U, who: Who, UrlPath(person): UrlPath<String>) -> Response {
    if let Err(r) = admin_of(&who) {
        return r;
    }
    let Some(u) = ctx.0.usage.clone() else {
        return off();
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        Json(json!({
            "person": person,
            "wallet": u.wallet(&person),
            "jobs": u.wallet_jobs(&person, 100),
            "additions": u.additions_of(&person),
        }))
        .into_response()
    })
    .await
}

#[derive(Deserialize)]
struct AddBody {
    credits: f64,
    #[serde(default)]
    eur: f64,
    #[serde(default)]
    note: String,
}

async fn admin_add(
    ctx: U,
    who: Who,
    UrlPath(person): UrlPath<String>,
    Json(b): Json<AddBody>,
) -> Response {
    let by = match admin_of(&who) {
        Ok(b) => b,
        Err(r) => return r,
    };
    let Some(u) = ctx.0.usage.clone() else {
        return off();
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        match u.add_credits(&by, &person, b.credits, b.eur, &b.note) {
            Ok(w) => Json(json!({ "ok": true, "person": person, "wallet": w })).into_response(),
            Err(e) => answer(StatusCode::BAD_REQUEST, &e),
        }
    })
    .await
}

/// The words a start at zero credits gets.
pub fn out_message() -> String {
    format!(
        "You're out of credits, so nothing new can start. Work already running will finish. \
         Recharge from the credits button at the top, or ask {ASK}."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usage() -> (tempfile::TempDir, Arc<Usage>) {
        let d = tempfile::tempdir().unwrap();
        let u = Usage::open(d.path().join("_usage"), vec![7u8; 32]).unwrap();
        (d, u)
    }

    fn line(job: &str, person: &str, usd: f64, started: u64) -> JobLine {
        JobLine {
            job: job.into(),
            person: person.into(),
            task: "brief".into(),
            usd,
            at: started,
            started: Some(started),
            source: None,
        }
    }

    #[test]
    fn no_wallet_until_something_is_added_and_then_jobs_take_credits() {
        let (_d, u) = usage();
        assert!(u.wallet("maya@acme").is_none());
        assert!(u.may_start("maya@acme"));
        u.add_credits("admin", "maya@acme", 750.0, 99.0, "pilot")
            .unwrap();
        let t = now();
        u.record("acme", line("j1", "maya@acme", 1.20, t), t);
        let w = u.wallet("maya@acme").unwrap();
        assert_eq!(w.added, 750.0);
        assert_eq!(w.used, 12.0);
        assert_eq!(w.balance, 738.0);
        assert!(!w.low && !w.out);
        // Someone else's job is not on Maya's seat.
        u.record("acme", line("j2", "tom@acme", 5.0, t), t);
        assert_eq!(u.wallet("maya@acme").unwrap().balance, 738.0);
    }

    #[test]
    fn zero_stops_new_work_for_that_person_only_and_never_for_napkin() {
        let (_d, u) = usage();
        let t = now();
        u.add_credits("admin", "maya@acme", 10.0, 0.0, "").unwrap();
        u.record("acme", line("j1", "maya@acme", 1.0, t), t);
        assert!(u.wallet("maya@acme").unwrap().out);
        assert!(!u.may_start("maya@acme"));
        assert!(u.may_start("tom@acme"), "no wallet: as before");
        u.add_credits("admin", "sai@napkin", 1.0, 0.0, "").unwrap();
        u.record("napkin", line("j3", "sai@napkin", 5.0, t), t);
        assert!(u.wallet("sai@napkin").unwrap().out);
        assert!(
            u.may_start("sai@napkin"),
            "Napkin is counted, never stopped"
        );
    }

    #[test]
    fn a_rate_change_applies_to_jobs_that_start_after_it() {
        let (_d, u) = usage();
        u.add_credits("admin", "maya@acme", 100.0, 0.0, "").unwrap();
        let before = now() - 10;
        u.record("acme", line("old", "maya@acme", 1.0, before), before);
        assert_eq!(u.wallet("maya@acme").unwrap().used, 10.0);
        u.set_rates("admin", 0.05, 0.15, None).unwrap();
        // The old job keeps its rate.
        assert_eq!(u.wallet("maya@acme").unwrap().used, 10.0);
        let after = now() + 1;
        u.record("acme", line("new", "maya@acme", 1.0, after), after);
        assert_eq!(
            u.wallet("maya@acme").unwrap().used,
            30.0,
            "the new job: $1 at $0.05 = 20"
        );
        // And it survives a restart.
        let dir = u.dir.clone();
        drop(u);
        let u2 = Usage::open(dir, vec![7u8; 32]).unwrap();
        assert_eq!(u2.wallet("maya@acme").unwrap().used, 30.0);
        assert_eq!(u2.credit_settings().rate_now().usd_per_credit, 0.05);
    }

    #[test]
    fn nonsense_rates_and_packs_are_refused() {
        let (_d, u) = usage();
        assert!(u.set_rates("a", 0.0, 0.15, None).is_err());
        assert!(u.set_rates("a", 0.1, -1.0, None).is_err());
        assert!(u.set_rates("a", f64::NAN, 0.15, None).is_err());
        assert!(u.set_packs("a", vec![], 23.0, false).is_err());
        let p = Pack {
            id: "x".into(),
            credits: 10,
            eur: None,
            label: String::new(),
        };
        assert!(u
            .set_packs("a", vec![p.clone(), p.clone()], 23.0, false)
            .is_err());
        assert!(u.set_packs("a", vec![p.clone()], 80.0, false).is_err());
        assert!(u.set_packs("a", vec![p], 23.0, false).is_ok());
        assert!(u.add_credits("a", "nobody", 10.0, 0.0, "").is_err());
        assert!(u.add_credits("a", "maya@acme", 0.0, 0.0, "").is_err());
    }

    #[test]
    fn pack_prices_add_vat_or_include_it() {
        let mut s = Settings::default();
        let pilot = s.pack("pilot").unwrap().clone();
        assert_eq!(s.price(&pilot), (99.0, 22.77, 121.77));
        let pitch = s.pack("pitch").unwrap().clone();
        assert_eq!(s.price(&pitch), (45.0, 10.35, 55.35), "300 × €0.15 + 23%");
        s.prices_include_vat = true;
        assert_eq!(s.price(&pilot), (80.49, 18.51, 99.0));
    }

    #[test]
    fn a_card_payment_credits_once() {
        let (_d, u) = usage();
        assert!(u
            .card_paid("cs_1", Some("pi_1"), "maya@acme", 750.0, 99.0, 22.77)
            .unwrap());
        assert!(!u
            .card_paid("cs_1", Some("pi_1"), "maya@acme", 750.0, 99.0, 22.77)
            .unwrap());
        assert_eq!(u.wallet("maya@acme").unwrap().balance, 750.0);
        let dir = u.dir.clone();
        drop(u);
        let u2 = Usage::open(dir, vec![7u8; 32]).unwrap();
        assert!(
            !u2.card_paid("cs_1", None, "maya@acme", 750.0, 99.0, 22.77)
                .unwrap(),
            "after a restart too"
        );
        assert_eq!(u2.wallet("maya@acme").unwrap().balance, 750.0);
    }

    #[test]
    fn production_jobs_are_charged_once_to_whoever_started_them() {
        let (_d, u) = usage();
        u.add_credits("admin", "maya@acme", 100.0, 0.0, "").unwrap();
        let created = chrono::Utc::now().to_rfc3339();
        let posted = json!({ "jobId": "j-1", "op": "frame", "state": "queued", "createdAt": created, "cost": { "currency": "USD", "unknown": true, "reserved": 0.4 } });
        u.record_production("maya@acme", &posted, true);
        // Running: nothing charged yet.
        let running = json!({ "jobId": "j-1", "op": "frame", "state": "fetching", "createdAt": created, "cost": { "currency": "USD", "unknown": true, "reserved": 0.4 } });
        u.record_production("tom@acme", &running, false);
        assert_eq!(u.wallet("maya@acme").unwrap().used, 0.0);
        // Over: confirmed plus the agents, read by Tom, paid by Maya, three reads, once.
        let done = json!({ "jobId": "j-1", "op": "frame", "state": "completed", "createdAt": created, "cost": { "currency": "USD", "unknown": false, "reserved": 0.4, "confirmed": 0.3, "agentUsd": 0.2 } });
        for _ in 0..3 {
            u.record_production("tom@acme", &done, false);
        }
        assert_eq!(u.wallet("maya@acme").unwrap().used, 5.0);
        assert!(u.wallet("tom@acme").is_none());
        // A job nobody saw start is not charged.
        let stray = json!({ "jobId": "j-2", "op": "frame", "state": "completed", "createdAt": created, "cost": { "currency": "USD", "unknown": false, "confirmed": 3.0 } });
        u.record_production("maya@acme", &stray, false);
        assert_eq!(u.wallet("maya@acme").unwrap().used, 5.0);
    }

    #[test]
    fn the_jobs_list_shows_credits_newest_first() {
        let (_d, u) = usage();
        u.add_credits("admin", "maya@acme", 100.0, 0.0, "").unwrap();
        let t = now();
        u.record("acme", line("a", "maya@acme", 0.5, t - 5), t - 5);
        u.record("acme", line("b", "maya@acme", 1.0, t), t);
        let jobs = u.wallet_jobs("maya@acme", 10);
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0].credits, 10.0);
        assert_eq!(jobs[1].credits, 5.0);
    }
}
