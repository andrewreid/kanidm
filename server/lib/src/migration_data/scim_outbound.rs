//! Provisional compiled additions for the guarded 1.14 migration. Never
//! install these through the directory schema manifest. The release level,
//! identifiers and provider evidence still require maintainer review.
use crate::prelude::*;

pub(crate) mod access;

/// Unsupported binaries cannot load the draft from a restored database or
/// start using its records. A release must first fence older replication peers.
pub(crate) const LEVEL_SUPPORTED: bool = cfg!(test)
    || (DOMAIN_TGT_LEVEL == DOMAIN_LEVEL_1_14
        && DOMAIN_MINIMUM_REPLICATION_LEVEL == DOMAIN_LEVEL_1_14
        && DOMAIN_MAXIMUM_REPLICATION_LEVEL == DOMAIN_LEVEL_1_14);

pub(crate) const DESTINATION_UUID: Uuid = uuid!("dded8b7e-0164-4674-b631-8acdda4b729a");
pub(crate) const DESTINATION: &str = "scimoutbounddestination";
pub(crate) const ASSIGNMENT: &str = "scimoutboundassignment";
pub(crate) const CONFIG: &str = "scimoutboundconfig";
pub(crate) const HISTORY: &str = "scimoutboundhistory";
pub(crate) const CREDENTIAL: &str = "scimoutboundcredential";
pub(crate) const HEALTH: &str = "scimoutboundhealth";

pub(crate) fn attributes() -> [SchemaAttribute; 4] {
    [
        SchemaAttribute {
            name: HEALTH.into(),
            uuid: uuid!("0d7a5f0e-5c0b-4a35-9a55-0b0c1d0b6f27"),
            description: "Writer readiness, progress and quarantine".into(),
            syntax: SyntaxType::PrivateBinary,
            ..Default::default()
        },
        SchemaAttribute {
            name: CONFIG.into(),
            uuid: uuid!("322061a0-eb27-411d-964c-c6d4f1956e26"),
            description: "Outbound SCIM destination, rules and writer designation".into(),
            syntax: SyntaxType::PrivateBinary,
            ..Default::default()
        },
        SchemaAttribute {
            name: HISTORY.into(),
            uuid: uuid!("9ba07259-3e39-42b3-a613-f4cac2a60490"),
            description: "Assignment intent, reservations and provider evidence".into(),
            syntax: SyntaxType::PrivateBinary,
            ..Default::default()
        },
        SchemaAttribute {
            name: CREDENTIAL.into(),
            uuid: uuid!("cef96593-11e9-4af1-a882-6878aece44d7"),
            description: "Endpoint-bound outbound SCIM credential".into(),
            syntax: SyntaxType::SecretUtf8String,
            ..Default::default()
        },
    ]
}

pub(crate) fn classes() -> [SchemaClass; 2] {
    [
        SchemaClass {
            name: DESTINATION.into(),
            uuid: DESTINATION_UUID,
            description: "Outbound SCIM destination".into(),
            systemmust: vec![CONFIG.into()],
            systemmay: vec![CREDENTIAL.into(), HEALTH.into()],
            ..Default::default()
        },
        SchemaClass {
            name: ASSIGNMENT.into(),
            uuid: uuid!("b5d38494-deb8-4a9b-98b5-8ed385c0e28f"),
            description: "Historical outbound SCIM assignment".into(),
            systemmust: vec![HISTORY.into()],
            ..Default::default()
        },
    ]
}
