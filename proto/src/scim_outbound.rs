//! Experimental administration of outbound SCIM Users. No inbound sync tokens
//! or provider resources cross this boundary.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use url::Url;
use uuid::Uuid;

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize,
)]
pub enum Source {
    Person(Uuid),
    Group(Uuid),
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub enum Eligibility {
    Assigned,
    ConfirmedRemoval,
    Unknown,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub enum Action {
    Create,
    UpdateDisplayName,
    UpdateAliases,
    Suspend,
    PendingReinstatement,
    NoChange,
    Hold,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Issue {
    UnknownPerson,
    UnknownScope,
    UnapprovedPrimary,
    MissingName,
    MissingDisplayName,
    MissingExtension,
    UnapprovedDisplayName,
    InvalidPrimary,
    DomainNotAllowed,
    DomainConflict,
    LoginConflict,
    AliasConflict,
    ReservedLogin,
    UnknownClaims,
    IncompleteProvider,
    UnverifiedOwnership,
    MissingLinkedUser,
    DisputedLogin,
    InvalidMapping,
    InvalidAlias,
    MissingRequiredAlias,
    MissingOptionalAlias,
    UnapprovedRouting,
    UnmanagedAlias,
    DisplayNameDifference,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub enum Mapping {
    Template(String),
    Fixed(String),
    LowercaseName { suffix: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AliasConfig {
    pub value: Mapping,
    pub required: bool,
    /// None applies to all account holders. An empty list grants nobody.
    pub sources: Option<BTreeSet<Source>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum DisplayOwnership {
    #[default]
    Authoritative,
    InitialOnly,
    ReportOnly,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuleConfig {
    pub sources: BTreeSet<Source>,
    pub primary: Mapping,
    pub display_name: bool,
    #[serde(default)]
    pub display_mapping: Option<Mapping>,
    #[serde(default)]
    pub display_ownership: DisplayOwnership,
    /// Stable mapping IDs distinguish a missing input from a removed grant.
    #[serde(default)]
    pub aliases: BTreeMap<Uuid, AliasConfig>,
    /// Retain the rule for suspension and recovery. Retirement is irreversible.
    pub retired: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AddressPolicy {
    Generic,
    Stalwart { domains: BTreeSet<String> },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Designation {
    pub replica: Uuid,
    pub generation: Uuid,
}

/// One replacement per rule. A direct-assignment delegate can only change
/// Person sources on an existing rule. Omitted rules are left untouched.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Proposal {
    pub revision: Uuid,
    pub rules: BTreeMap<Uuid, RuleConfig>,
    pub loss_threshold: Option<u32>,
}

/// The client explicitly acknowledges this exact set. It is never a capability.
/// Recompute the entire review under current authority in the write transaction.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Review {
    pub actor: Uuid,
    pub destination: Uuid,
    pub proposal: Proposal,
    pub losses: BTreeSet<Loss>,
    pub previous_threshold: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Loss {
    pub assignment: Uuid,
    pub person: Uuid,
    pub rule: Uuid,
}

impl Review {
    pub fn requires_confirmation(&self) -> bool {
        self.losses.len() > self.previous_threshold as usize
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Query {
    Status,
    Explain { person: Uuid },
    Preview(Proposal),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mutation {
    /// Omitted only when creating a new destination.
    pub destination: Option<Uuid>,
    pub command: Command,
}

/// An exact, destination-bound review of a complete provider inventory. The opaque evidence
/// binds the inventory and current recovery records without exposing provider resources.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecoveryReview {
    pub destination: Uuid,
    pub revision: Uuid,
    pub generation: Uuid,
    pub evidence: String,
    /// These resources remain held; accepting a review does not establish ownership.
    pub unresolved: usize,
}

/// Do not implement Debug. Never return or log credentials or decoder errors.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Create {
        endpoint: Url,
        policy: AddressPolicy,
    },
    Apply {
        proposal: Proposal,
        confirmation: Option<Review>,
    },
    /// Renew all approvals for this exact saved rule under current authority.
    /// Qualification paths and provider assignment identities stay unchanged.
    Reapprove {
        revision: Uuid,
        rule: Uuid,
    },
    Endpoint {
        revision: Uuid,
        endpoint: Url,
    },
    Designate {
        revision: Uuid,
        replica: Uuid,
    },
    SetCredential {
        revision: Uuid,
        token: String,
    },
    ClearCredential {
        revision: Uuid,
    },
    /// Confirm this exact configuration on its already activated writer.
    Enable {
        revision: Uuid,
        generation: Uuid,
    },
    Activate {
        revision: Uuid,
        generation: Uuid,
        previous_writer_isolated: bool,
    },
    Deactivate {
        revision: Uuid,
        generation: Uuid,
    },
    /// Permanently stop this active generation for planned handover.
    Drain {
        revision: Uuid,
        generation: Uuid,
    },
    ReviewRecovery {
        revision: Uuid,
        generation: Uuid,
    },
    FinishRecovery {
        review: RecoveryReview,
        previous_writer_isolated: bool,
        inflight_work_accounted_for: bool,
    },
    Pause {
        revision: Uuid,
    },
    Resume {
        revision: Uuid,
    },
    TestCredential {
        revision: Uuid,
    },
    Retry {
        revision: Uuid,
        person: Uuid,
        rule: Uuid,
    },
}

#[derive(Debug, Serialize, Deserialize)]
pub struct EffectiveAccess {
    pub configure: bool,
    /// The saved-rule visibility/evidence needed for enable and recovery review.
    pub enable: bool,
    pub endpoint: bool,
    pub group: bool,
    pub routing: bool,
    pub display: bool,
    pub designate: bool,
    pub credential: bool,
    pub rules: bool,
    pub assign: bool,
    pub retry: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalActivation {
    Active,
    Inactive,
    NotDesignated,
    Unavailable,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WriterBlock {
    Disabled,
    Paused,
    Inactive,
    NotDesignated,
    Unavailable,
    CredentialRejected,
    Held,
    Changed,
    Busy,
}

/// Why a whole destination fails, rather than one assignment.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureReason {
    CredentialRejected,
    /// No connection was established.
    Unreachable,
    /// The provider or a gateway answers nothing usefully.
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Failure {
    pub reason: FailureReason,
    /// The first of these failures. Retries don't change it.
    pub since: u64,
    /// The writer sends nothing until it checks the destination at this time. A changed
    /// configuration, such as a new credential, is checked immediately.
    pub quarantined_until: Option<u64>,
}

/// The writer's last known progress, from its replicated records. Times are Unix seconds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Health {
    /// An active writer updates this at least every hour, even without work. If it is much older
    /// then the writer has stopped, or its changes don't reach this server.
    pub seen_at: Option<u64>,
    /// When every assignment was last compared with the provider.
    pub completed_at: Option<u64>,
    /// Assignments that need something other than another request.
    pub held: usize,
    /// Users at the provider that carry an assignment's identifier, but that nothing links to it.
    /// Some may belong to people who should have been suspended.
    pub unresolved: usize,
    /// The earliest time from which a User should have been suspended, but isn't.
    pub suspension_due_since: Option<u64>,
    pub failure: Option<Failure>,
    /// An earlier writer may have sent requests that are missing here. No Users are created until
    /// an operator completes the recovery.
    pub recovery_required: bool,
    /// The designated writer stopped for good. The destination needs a new designation.
    pub drained: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Status {
    pub destination: Uuid,
    pub revision: Uuid,
    pub enabled: bool,
    pub paused: bool,
    /// The responding writer host, visible only to a caller who can designate it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_replica: Option<Uuid>,
    pub local_activation: LocalActivation,
    /// Last completed credential probe on this process at this revision, in Unix seconds.
    pub last_credential_test: Option<u64>,
    pub configured: bool,
    /// Credential administrators must be able to verify the bound endpoint.
    pub endpoint: Option<Url>,
    pub policy: Option<AddressPolicy>,
    pub designation: Option<Designation>,
    pub loss_threshold: u32,
    pub pending_suspensions: usize,
    pub outstanding: usize,
    pub health: Health,
    pub access: EffectiveAccess,
    /// Omitted if any source or mapping is not visible.
    pub rules: Option<BTreeMap<Uuid, RuleConfig>>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Explanation {
    pub rule: Uuid,
    pub assignment: Uuid,
    pub eligibility: Eligibility,
    pub paths: BTreeSet<Source>,
    pub action: Action,
    pub issues: Vec<Issue>,
    pub warnings: Vec<Issue>,
    pub desired_aliases: BTreeSet<String>,
    pub primary_difference: Option<String>,
    pub observed_at: Option<u64>,
    pub outstanding: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reply {
    Applied {
        destination: Uuid,
        revision: Uuid,
    },
    Impact {
        review: Review,
        confirmation_required: bool,
    },
    Status(Box<Status>),
    /// Absence means the caller lacks sufficient visibility for a decision.
    Explanation(Option<Vec<Explanation>>),
    Activated,
    Deactivated,
    Drained,
    RecoveryReview(Option<RecoveryReview>),
    RecoveryFinished,
    CredentialVerified,
    Reconciled,
    WriterBlocked(WriterBlock),
    /// No writer is registered on this host.
    WriterUnavailable,
}
