//! The required decision after a create attempt, from the evidence that a writer can have.
//!
//! This is the contract that the exporter must satisfy, not its implementation. Nothing here may
//! use what the fixture or proxy know about the real outcome.

use super::client::{
    same_ignoring_case, CreateOutcome, Lookup, NewUser, ObservedUser, Query, ScimClient,
};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::time::Instant;
use uuid::Uuid;

/// The page size for lookups that should have at most one match. A second match must be visible.
const LOOKUP_PAGE_SIZE: usize = 10;

const TOO_MANY_REQUESTS: u16 = 429;

/// How many seconds a creation time must be after the HTTP `Date` of the first lookup. Either one
/// can be a whole second that was rounded up or down. An older User can therefore seem to be up to
/// one second newer than the lookup, but not two.
const MIN_AGE_GAP: i64 = 2;

/// How long to wait between the first lookup and the first attempt. The writer's own User then has
/// the required gap, however the two times are rounded.
const FIRST_ATTEMPT_DELAY: Duration = Duration::from_secs(3);

/// What a writer must persist before it sends a create request, and update afterwards.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Intent {
    pub user: NewUser,
    /// This changes with the request, or when an operator asks to try the same one again.
    pub revision: u32,
    /// The provider's `Date` at a complete lookup, before the first attempt, that found neither
    /// the `externalId` nor the login. A User created later can't be a pre-existing account.
    pub absent_at: Option<i64>,
    pub attempts: Vec<Attempt>,
}

impl Intent {
    /// The attempts that may have created a User, or still can.
    fn outstanding(&self) -> impl Iterator<Item = &Attempt> {
        self.attempts.iter().filter(|attempt| {
            matches!(
                attempt.outcome,
                CreateOutcome::Uncertain | CreateOutcome::Unverified { .. }
            )
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Attempt {
    pub correlation_id: Uuid,
    /// The revision of the intent that this attempted.
    pub revision: u32,
    /// The login that this requested. The intent's login can change later.
    pub login: String,
    /// This is [`CreateOutcome::Uncertain`] from before dispatch until there is a better answer.
    pub outcome: CreateOutcome,
    /// When the provider permits another attempt, in seconds since the epoch by the writer's
    /// clock.
    pub retry_at: Option<u64>,
}

/// Both lookups must start after the last attempt ended.
#[derive(Clone, Debug, Serialize)]
pub struct Evidence {
    pub by_external_id: Lookup,
    pub by_login: Lookup,
    /// The assignment currently permits creating the User.
    pub eligible: bool,
    /// Seconds since the epoch by the writer's clock.
    pub now: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub enum Decision {
    /// The User belongs to this assignment. If the person is no longer eligible, suspend it.
    Link {
        id: String,
    },
    /// Creating the User is safe. Without earlier attempts this is the first one.
    Retry,
    Hold(HoldReason),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum HoldReason {
    IncompleteLookup,
    /// The lookups disagree about the assignment's User. Look again.
    InconsistentLookups,
    MultipleMatches,
    /// Another User has the login.
    LoginConflict,
    /// One User has the `externalId`, but nothing shows that this intent created it.
    OwnershipUnproven,
    /// The provider confirmed a User that can't be found, or that has been replaced.
    LinkedUserMissing,
    /// An earlier create request may still succeed.
    AttemptOutstanding,
    NotEligible,
    /// The provider asked for a delay that hasn't ended.
    RateLimited,
    /// The provider refused this revision, so the same request would fail again.
    Refused,
}

pub fn decide(intent: &Intent, evidence: &Evidence) -> Decision {
    use HoldReason::*;

    if !evidence.by_external_id.complete || !evidence.by_login.complete {
        return Decision::Hold(IncompleteLookup);
    }
    let matched = match evidence.by_external_id.matches.as_slice() {
        [] => None,
        [user] => Some(user),
        _ => return Decision::Hold(MultipleMatches),
    };
    if let Some(matched) = matched {
        // The User changed between the lookups, so neither shows what it is now.
        let changed = |user: &ObservedUser| {
            user.id == matched.id
                && (user.external_id != matched.external_id
                    || !same_ignoring_case(&user.user_name, &matched.user_name))
        };
        if evidence.by_login.matches.iter().any(changed) {
            return Decision::Hold(InconsistentLookups);
        }
    }
    if let Some(other) = evidence
        .by_login
        .matches
        .iter()
        .find(|user| Some(&user.id) != matched.map(|matched| &matched.id))
    {
        let same_assignment = other.external_id.as_ref() == Some(&intent.user.external_id);
        return Decision::Hold(if matched.is_none() && same_assignment {
            InconsistentLookups
        } else {
            LoginConflict
        });
    }

    let confirmed = intent
        .attempts
        .iter()
        .find_map(|attempt| match &attempt.outcome {
            CreateOutcome::Created { id } => Some(id),
            _ => None,
        });
    let outstanding = intent.outstanding().next().is_some();

    match (matched, confirmed) {
        (Some(user), Some(id)) if user.id == *id => Decision::Link { id: id.clone() },
        (_, Some(_)) => Decision::Hold(LinkedUserMissing),
        (Some(user), None) if outstanding && created_by(intent, user) => Decision::Link {
            id: user.id.clone(),
        },
        (Some(_), None) => Decision::Hold(OwnershipUnproven),
        (None, None) if outstanding => Decision::Hold(AttemptOutstanding),
        (None, None) if !evidence.eligible => Decision::Hold(NotEligible),
        (None, None) => match intent.attempts.last() {
            Some(Attempt {
                outcome:
                    CreateOutcome::Rejected {
                        status: TOO_MANY_REQUESTS,
                        ..
                    },
                retry_at,
                ..
            }) if retry_at.is_some_and(|retry_at| evidence.now < retry_at) => {
                Decision::Hold(RateLimited)
            }
            Some(Attempt {
                outcome: CreateOutcome::Rejected { status, .. },
                revision,
                ..
            }) if *status != TOO_MANY_REQUESTS && *revision == intent.revision => {
                Decision::Hold(Refused)
            }
            _ => Decision::Retry,
        },
    }
}

/// Whether a User with the right `externalId` comes from this intent's own attempt.
///
/// This only uses attributes from RFC 7643 and the HTTP `Date`, so it applies to any provider. If
/// a provider omits one of them then nothing is proven.
///
/// This excludes every User from before the first lookup. It can't exclude one that another client in the same provisioning domain creates later with the same `externalId` and
/// login. See the limits in `README.md`.
///
/// Both times must be from the same clock.
fn created_by(intent: &Intent, user: &ObservedUser) -> bool {
    intent
        .outstanding()
        .any(|attempt| same_ignoring_case(&user.user_name, &attempt.login))
        && matches!(
            (intent.absent_at, user.created),
            (Some(absent_at), Some(created)) if created >= absent_at.saturating_add(MIN_AGE_GAP)
        )
}

fn since_epoch() -> Duration {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("Invalid system time")
}

/// When a delay ends, in whole seconds since the epoch. This rounds up, so that it never ends
/// early.
pub fn retry_deadline(now: Duration, seconds: u64) -> u64 {
    let started = now.as_secs() + u64::from(now.subsec_nanos() > 0);
    started.saturating_add(seconds)
}

/// Performs one assignment's create, keeping its intent on disk like a writer would.
///
/// Dropping this at any point is equivalent to stopping the process.
pub struct Runner {
    client: ScimClient,
    path: PathBuf,
    intent: Intent,
    /// The earliest time for the first attempt, after a lookup permitted it.
    ready_at: Option<Instant>,
}

impl Runner {
    pub fn new(client: ScimClient, path: PathBuf, user: NewUser) -> Self {
        let runner = Runner {
            client,
            path,
            intent: Intent {
                user,
                revision: 1,
                absent_at: None,
                attempts: Vec::new(),
            },
            ready_at: None,
        };
        runner.save();
        runner
    }

    /// Continue from the persisted intent alone.
    pub fn restart(client: ScimClient, path: PathBuf) -> Self {
        let saved = std::fs::read(&path).expect("Failed to read intent");
        let intent = serde_json::from_slice(&saved).expect("Invalid intent");
        Runner {
            client,
            path,
            intent,
            ready_at: None,
        }
    }

    pub fn intent(&self) -> &Intent {
        &self.intent
    }

    fn save(&self) {
        let saved = serde_json::to_vec(&self.intent).expect("Failed to encode intent");
        std::fs::write(&self.path, saved).expect("Failed to write intent");
    }

    /// Change the request, or permit the same one again because the cause of a refusal was
    /// corrected. Earlier attempts still count as evidence.
    pub fn revise(&mut self, user: NewUser) {
        assert!(
            user.external_id == self.intent.user.external_id,
            "A different assignment needs its own intent"
        );
        self.intent.user = user;
        self.intent.revision += 1;
        self.save();
    }

    /// Read the Users that the provider created without returning them.
    async fn verify_created(&mut self) {
        for attempt in &mut self.intent.attempts {
            if let CreateOutcome::Unverified { location } = &attempt.outcome {
                attempt.outcome = self
                    .client
                    .verify(
                        location.clone(),
                        &self.intent.user.external_id,
                        &attempt.login,
                    )
                    .await;
            }
        }
        self.save();
    }

    /// Look the assignment up and decide what to do.
    pub async fn reconcile(&mut self, eligible: bool) -> (Evidence, Decision) {
        self.verify_created().await;
        let user = &self.intent.user;
        // Resolve what was sent before what is wanted now.
        let login = self
            .intent
            .outstanding()
            .last()
            .map_or(&user.login, |attempt| &attempt.login);
        let evidence = Evidence {
            by_external_id: self
                .client
                .lookup(Query::ExternalId(&user.external_id), LOOKUP_PAGE_SIZE)
                .await,
            by_login: self
                .client
                .lookup(Query::UserName(login), LOOKUP_PAGE_SIZE)
                .await,
            eligible,
            now: since_epoch().as_secs(),
        };
        let decision = decide(&self.intent, &evidence);
        if self.intent.attempts.is_empty() && decision == Decision::Retry {
            // The later of the two lookups, so that nothing between them counts as new.
            self.intent.absent_at = evidence.by_login.provider_time;
            self.ready_at = Some(Instant::now() + FIRST_ATTEMPT_DELAY);
            self.save();
        }
        (evidence, decision)
    }

    /// Send one create request. Only do this after [`Decision::Retry`].
    pub async fn dispatch(&mut self) -> CreateOutcome {
        if let Some(ready_at) = self.ready_at.take() {
            tokio::time::sleep_until(ready_at).await;
        }
        let correlation_id = Uuid::new_v4();
        self.intent.attempts.push(Attempt {
            correlation_id,
            revision: self.intent.revision,
            login: self.intent.user.login.clone(),
            outcome: CreateOutcome::Uncertain,
            retry_at: None,
        });
        self.save();

        let outcome = self.client.create(&self.intent.user, correlation_id).await;

        if let Some(attempt) = self.intent.attempts.last_mut() {
            attempt.outcome = outcome.clone();
            if let CreateOutcome::Rejected {
                retry_after: Some(seconds),
                ..
            } = outcome
            {
                attempt.retry_at = Some(retry_deadline(since_epoch(), seconds));
            }
        }
        self.save();
        outcome
    }
}
