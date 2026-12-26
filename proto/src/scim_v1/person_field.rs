//! The custom fields of persons: their labels, and who can see and change them.

use super::server::ScimReference;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ToSchema)]
pub struct PersonFields {
    /// The fields that the user can see, by name.
    pub fields: Vec<PersonField>,
    /// Absent for a user who can't see how the fields are set up.
    pub publication: Option<PersonFieldPublication>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ToSchema)]
pub struct PersonField {
    /// The name of the attribute.
    pub name: String,
    pub uuid: Uuid,
    /// What people see.
    pub label: Option<String>,
    /// Absent for a user who can't manage it.
    pub access: Option<PersonFieldAccess>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ToSchema)]
pub struct PersonFieldAccess {
    /// The group with members who can see and change the field.
    pub group: Option<ScimReference>,
    pub own: OwnFieldAccess,
    /// The names of the other access control profiles for the field.
    pub others: Vec<String>,
}

/// What people can do with a field on their own profile.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum OwnFieldAccess {
    Hidden,
    Shown,
    Changeable,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PersonFieldPublication {
    pub state: PublicationState,
    /// The host name of the only server that can add and label fields.
    pub publisher: Option<String>,
    /// No field has a label yet. Servers with an older version stop replicating with the first one.
    pub first_label: bool,
    /// The user can add and label fields while their session has privileges.
    pub can_publish: bool,
    /// The user can change the access to fields while their session has privileges.
    pub can_grant: bool,
}

/// Whether this server can add and label fields.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum PublicationState {
    Ready,
    /// Another server does it.
    Elsewhere,
    /// Not until somebody confirms the state of this server after a restore.
    Paused,
    /// The configuration doesn't name a server for it.
    Unset,
}

#[derive(Serialize, Deserialize, Debug, Clone, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PersonFieldCreate {
    pub name: String,
    pub label: String,
    pub access: PersonFieldGrant,
}

/// What is absent stays as it is.
#[derive(Serialize, Deserialize, Debug, Clone, Default, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PersonFieldUpdate {
    pub label: Option<String>,
    pub access: Option<PersonFieldGrant>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PersonFieldGrant {
    /// The group with members who can see and change the field. This is null for nobody. It can't be
    /// absent, so that a change doesn't take away access by mistake.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub group: Option<Uuid>,
    pub own: OwnFieldAccess,
}
