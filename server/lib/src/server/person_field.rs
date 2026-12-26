//! The custom fields of persons: their labels, and who can see and change them.
//!
//! The name and label of a field are in the schema manifest of the domain, and the access to it is in
//! access control profiles. Every change here is an ordinary change of these entries by the user, so
//! it needs the same permissions as one that the user makes directly.

use super::{
    access::{Access, AccessControlsTransaction},
    identity::AccessScope,
    QueryServerReadTransaction, QueryServerTransactionPublic, QueryServerWriteTransaction,
};
use crate::{
    be::BackendTransaction,
    entry::entry_init_fn,
    event::DeleteEvent,
    migration_data::dl_1_13::access::{
        FILTER_ANDNOT_HP_OR_RECYCLED_OR_TOMBSTONE, FILTER_ANDNOT_TOMBSTONE_OR_RECYCLED,
    },
    prelude::*,
    schema::manifest::{DomainSchemaManifest, ManifestSyntax, PersonAttribute},
};
use kanidm_proto::{
    internal::{EntryTypeAccess, Filter as ProtoFilter},
    scim_v1::{
        person_field::{
            OwnFieldAccess, PersonField, PersonFieldAccess, PersonFieldCreate, PersonFieldGrant,
            PersonFieldPublication, PersonFieldUpdate, PersonFields, PublicationState,
        },
        server::ScimReference,
    },
};
use std::{collections::BTreeSet, sync::Arc};

/// Everything that decides what a profile permits.
const PROFILE_ATTRIBUTES: [Attribute; 12] = [
    Attribute::Name,
    Attribute::AcpEnable,
    Attribute::AcpReceiver,
    Attribute::AcpReceiverGroup,
    Attribute::AcpTargetScope,
    Attribute::AcpSearchAttr,
    Attribute::AcpModifyPresentAttr,
    Attribute::AcpModifyRemovedAttr,
    Attribute::AcpModifyClass,
    Attribute::AcpModifyPresentClass,
    Attribute::AcpModifyRemoveClass,
    Attribute::AcpCreateAttr,
];

/// The attributes of a profile that name the fields which it permits something with.
const FIELD_LISTS: [Attribute; 4] = [
    Attribute::AcpSearchAttr,
    Attribute::AcpModifyPresentAttr,
    Attribute::AcpModifyRemovedAttr,
    Attribute::AcpCreateAttr,
];

/// What a user can do about the fields while their session has privileges.
#[derive(Clone, Copy)]
pub(super) struct PersonFieldPermissions {
    view: bool,
    publish: bool,
    grant: bool,
}

impl From<PersonFieldPermissions> for EntryTypeAccess {
    fn from(permissions: PersonFieldPermissions) -> Self {
        EntryTypeAccess {
            view: permissions.view,
            create: permissions.view && permissions.publish && permissions.grant,
        }
    }
}

#[derive(Clone, Copy)]
enum ProfileKind {
    /// The group reads the field of everybody.
    Read,
    /// The group changes the field of everybody without high privileges.
    Change,
    /// People read their own value, and perhaps change it.
    Own,
}

const PROFILE_KINDS: [ProfileKind; 3] = [ProfileKind::Read, ProfileKind::Change, ProfileKind::Own];

fn profile_name(kind: ProfileKind, field: &PersonAttribute) -> String {
    let kind = match kind {
        ProfileKind::Read => "read",
        ProfileKind::Change => "change",
        ProfileKind::Own => "own",
    };
    format!("custom_field_{kind}_{}", field.uuid)
}

fn profile(
    kind: ProfileKind,
    field: &PersonAttribute,
    receiver: Uuid,
    can_change: bool,
) -> EntryInitNew {
    let person = match_class_filter!(EntryClass::Person);
    let target = match kind {
        ProfileKind::Read => vec![person, FILTER_ANDNOT_TOMBSTONE_OR_RECYCLED.clone()],
        ProfileKind::Change => vec![
            person,
            match_class_filter!(EntryClass::Account),
            FILTER_ANDNOT_HP_OR_RECYCLED_OR_TOMBSTONE.clone(),
        ],
        ProfileKind::Own => vec![person, ProtoFilter::SelfUuid],
    };
    let mut classes = vec![
        EntryClass::AccessControlProfile,
        EntryClass::AccessControlReceiverGroup,
        EntryClass::AccessControlTargetScope,
    ];
    let mut lists = Vec::new();
    if !matches!(kind, ProfileKind::Change) {
        classes.push(EntryClass::AccessControlSearch);
        lists.push(Attribute::AcpSearchAttr);
    }
    if can_change {
        classes.push(EntryClass::AccessControlModify);
        lists.extend([
            Attribute::AcpModifyPresentAttr,
            Attribute::AcpModifyRemovedAttr,
        ]);
    }
    entry_init_fn(
        classes
            .into_iter()
            .map(|class| (Attribute::Class, class.to_value()))
            .chain(
                lists
                    .into_iter()
                    .map(|list| (list, Value::new_iutf8n(&field.name))),
            )
            .chain([
                (
                    Attribute::Name,
                    Value::new_iname(&profile_name(kind, field)),
                ),
                (
                    Attribute::Description,
                    Value::new_utf8(format!("Access to the custom field {}", field.name)),
                ),
                (Attribute::AcpReceiverGroup, Value::ReferN(receiver)),
                (
                    Attribute::AcpTargetScope,
                    Value::new_json_filter(ProtoFilter::And(target)),
                ),
            ]),
    )
}

fn group_profiles(field: &PersonAttribute, group: Uuid) -> [EntryInitNew; 2] {
    [
        profile(ProfileKind::Read, field, group, false),
        profile(ProfileKind::Change, field, group, true),
    ]
}

fn own_profile(field: &PersonAttribute, own: OwnFieldAccess) -> Option<EntryInitNew> {
    let can_change = match own {
        OwnFieldAccess::Hidden => return None,
        OwnFieldAccess::Shown => false,
        OwnFieldAccess::Changeable => true,
    };
    Some(profile(
        ProfileKind::Own,
        field,
        UUID_IDM_ALL_PERSONS,
        can_change,
    ))
}

/// The profiles for an access that the user chose.
fn profiles(field: &PersonAttribute, grant: PersonFieldGrant) -> Vec<EntryInitNew> {
    grant
        .group
        .into_iter()
        .flat_map(|group| group_profiles(field, group))
        .chain(own_profile(field, grant.own))
        .collect()
}

/// Whether an entry is exactly this profile. Somebody can have changed it since it was created.
fn is_profile(entry: &EntrySealedCommitted, profile: &EntryInitNew) -> bool {
    let object: &str = EntryClass::Object.into();
    let has_same_classes = match (
        entry.get_ava_as_iutf8(Attribute::Class),
        profile.get_ava_as_iutf8(Attribute::Class),
    ) {
        // The server adds this class.
        (Some(classes), Some(expected)) => {
            classes.iter().filter(|class| *class != object).eq(expected)
        }
        _ => false,
    };
    has_same_classes
        && PROFILE_ATTRIBUTES
            .iter()
            .all(|attr| entry.get_ava_set(attr) == profile.get_ava_set(attr))
}

fn mentions(profile: &EntrySealedCommitted, field: &PersonAttribute) -> bool {
    let name = PartialValue::new_iutf8(&field.name);
    FIELD_LISTS
        .iter()
        .any(|list| profile.attribute_equality(list, &name))
}

/// Whether a profile decides about the field, or a change of the access replaces it.
fn is_about(profile: &EntrySealedCommitted, field: &PersonAttribute) -> bool {
    mentions(profile, field)
        || PROFILE_KINDS.iter().any(|kind| {
            let name = PartialValue::new_iname(&profile_name(*kind, field));
            profile.attribute_equality(Attribute::Name, &name)
        })
}

/// The access that these profiles permit, and the names of those that this module didn't create.
fn access_of(
    field: &PersonAttribute,
    enabled: &[&Arc<EntrySealedCommitted>],
) -> (PersonFieldGrant, Vec<String>) {
    let exists = |profile: &EntryInitNew| enabled.iter().any(|entry| is_profile(entry, profile));
    let group = enabled
        .iter()
        .filter_map(|entry| entry.get_ava_single_refer(Attribute::AcpReceiverGroup))
        .find(|group| group_profiles(field, *group).iter().all(exists));
    let own = [OwnFieldAccess::Changeable, OwnFieldAccess::Shown]
        .into_iter()
        .find(|own| own_profile(field, *own).as_ref().is_some_and(exists))
        .unwrap_or(OwnFieldAccess::Hidden);
    let grant = PersonFieldGrant { group, own };

    let known = profiles(field, grant);
    let mut others: Vec<_> = enabled
        .iter()
        .filter(|entry| !known.iter().any(|profile| is_profile(entry, profile)))
        .map(|entry| entry.get_display_id())
        .collect();
    others.sort_unstable();
    (grant, others)
}

fn allows(access: &Access, attr: &Attribute) -> bool {
    match access {
        Access::Grant => true,
        Access::Deny => false,
        Access::Allow(attrs) => attrs.contains(attr),
    }
}

/// Whether the user can read and change the manifest once their session has privileges.
fn manifest_access<'a>(
    accesscontrols: &impl AccessControlsTransaction<'a>,
    ident: &Identity,
    domain: Arc<EntrySealedCommitted>,
) -> Result<(bool, bool), OperationError> {
    let permissions = accesscontrols.effective_permission_check(
        &ident.project_with_scope(AccessScope::ReadWrite),
        None,
        &[domain],
    )?;
    let manifest = Attribute::DomainSchemaManifest;
    Ok(permissions.first().map_or((false, false), |access| {
        (
            allows(&access.search, &manifest),
            allows(&access.modify_pres, &manifest) && allows(&access.modify_rem, &manifest),
        )
    }))
}

/// The UUIDs of those profiles of which the user can see everything that matters here.
fn visible_profiles<'a>(
    accesscontrols: &impl AccessControlsTransaction<'a>,
    ident: &Identity,
    profiles: &[Arc<EntrySealedCommitted>],
) -> Result<BTreeSet<Uuid>, OperationError> {
    Ok(accesscontrols
        .effective_permission_check(ident, None, profiles)?
        .into_iter()
        .zip(profiles)
        .filter(|(access, profile)| {
            PROFILE_ATTRIBUTES
                .iter()
                .chain([&Attribute::Class, &Attribute::Uuid])
                .filter(|attr| profile.attribute_pres(attr))
                .all(|attr| allows(&access.search, attr))
        })
        .map(|(_, profile)| profile.get_uuid())
        .collect())
}

/// Whether the user can create each kind of profile.
fn can_grant<'a>(accesscontrols: &impl AccessControlsTransaction<'a>, ident: &Identity) -> bool {
    // Any field does for this.
    let field = PersonAttribute {
        name: "ext_access_check".to_string(),
        label: None,
        syntax: ManifestSyntax::String,
        uuid: Uuid::new_v4(),
    };
    let everything = PersonFieldGrant {
        group: Some(UUID_IDM_ALL_PERSONS),
        own: OwnFieldAccess::Changeable,
    };
    profiles(&field, everything)
        .iter()
        .all(|profile| accesscontrols.create_effective_check(ident, profile))
}

impl QueryServerReadTransaction<'_> {
    pub(super) fn person_field_permissions(
        &mut self,
        ident: &Identity,
    ) -> Result<PersonFieldPermissions, OperationError> {
        let domain = self.get_db_domain()?;
        let (view, publish) = manifest_access(self.get_accesscontrols(), ident, domain)?;
        let grant = can_grant(
            self.get_accesscontrols(),
            &ident.project_with_scope(AccessScope::ReadWrite),
        );
        Ok(PersonFieldPermissions {
            view,
            publish,
            grant,
        })
    }

    /// The fields that this user can see. Only users who can read the manifest also see how the
    /// fields are set up.
    #[instrument(level = "debug", skip_all)]
    pub fn person_fields(&mut self, ident: &Identity) -> Result<PersonFields, OperationError> {
        let manifest = self.domain_schema_manifest()?;
        let fields = manifest
            .as_ref()
            .map(DomainSchemaManifest::person_attributes)
            .unwrap_or_default();
        let permissions = self.person_field_permissions(ident)?;

        if !permissions.view {
            let mut readable = Vec::new();
            for field in fields {
                let attr = Attribute::from(field.name.as_str());
                let persons = f_eq(Attribute::Class, EntryClass::Person.into());
                match self.can_read(ident, &attr, persons) {
                    Ok(true) => readable.push(person_field(field, None)),
                    // Unknown, so this doesn't say that the field exists.
                    Ok(false) | Err(OperationError::ResourceLimit) => {}
                    Err(err) => return Err(err),
                }
            }
            return Ok(PersonFields {
                fields: readable,
                publication: None,
            });
        }

        // The user sees who has access to a field if they can see every profile that is about it.
        let relevant: Vec<_> = if permissions.grant && !fields.is_empty() {
            // Also those that are disabled, because a change replaces them.
            self.internal_search(filter!(f_eq(
                Attribute::Class,
                EntryClass::AccessControlProfile.into()
            )))?
            .into_iter()
            .filter(|profile| fields.iter().any(|field| is_about(profile, field)))
            .collect()
        } else {
            Vec::new()
        };
        let visible = visible_profiles(self.get_accesscontrols(), ident, &relevant)?;

        let mut shown = Vec::with_capacity(fields.len());
        for field in fields {
            let (enabled, unused): (Vec<_>, Vec<_>) = relevant
                .iter()
                .filter(|profile| is_about(profile, field))
                .partition(|profile| {
                    mentions(profile, field)
                        && profile.get_ava_single_bool(Attribute::AcpEnable) != Some(false)
                });
            let access = if permissions.grant
                && enabled
                    .iter()
                    .chain(&unused)
                    .all(|entry| visible.contains(&entry.get_uuid()))
            {
                let (PersonFieldGrant { group, own }, others) = access_of(field, &enabled);
                let group = group
                    .map(|uuid| {
                        self.uuid_to_spn(uuid).map(|spn| ScimReference {
                            uuid,
                            value: spn.map_or_else(
                                || uuid.to_string(),
                                |spn| spn.to_proto_string_clone(),
                            ),
                        })
                    })
                    .transpose()?;
                Some(PersonFieldAccess { group, own, others })
            } else {
                None
            };
            shown.push(person_field(field, access));
        }

        let state = if !self.can_publish_schema_manifest {
            match self.schema_manifest_publisher {
                Some(_) => PublicationState::Elsewhere,
                None => PublicationState::Unset,
            }
        } else if self.get_be_txn().schema_publication_paused()? {
            PublicationState::Paused
        } else {
            PublicationState::Ready
        };

        Ok(PersonFields {
            fields: shown,
            publication: Some(PersonFieldPublication {
                state,
                publisher: self
                    .schema_manifest_publisher
                    .and_then(|publisher| publisher.host_str())
                    .map(str::to_string),
                first_label: !manifest
                    .as_ref()
                    .is_some_and(DomainSchemaManifest::has_labels),
                can_publish: permissions.publish,
                can_grant: permissions.grant,
            }),
        })
    }
}

fn person_field(field: &PersonAttribute, access: Option<PersonFieldAccess>) -> PersonField {
    PersonField {
        name: field.name.clone(),
        uuid: field.uuid,
        label: field.label.clone(),
        access,
    }
}

impl QueryServerWriteTransaction<'_> {
    /// Add a field with its label and access. If one of them fails, then the caller must not commit.
    #[instrument(level = "debug", skip_all)]
    pub fn person_field_create(
        &mut self,
        ident: &Identity,
        create: &PersonFieldCreate,
    ) -> Result<(), OperationError> {
        let PersonFieldCreate {
            name,
            label,
            access,
        } = create;
        // As the manifest does.
        let name = &name.to_ascii_lowercase();
        let previous = self.visible_schema_manifest(ident)?;
        if find_field(previous.as_ref(), name).is_some() {
            return Err(OperationError::AttributeUniqueness(vec![
                Attribute::DomainSchemaManifest,
            ]));
        }
        let field = self.publish_person_field(ident, previous.as_ref(), name, label)?;
        self.set_person_field_access(ident, &field, *access)
    }

    /// Change the label or access of a field. If one of them fails, then the caller must not commit.
    #[instrument(level = "debug", skip_all)]
    pub fn person_field_update(
        &mut self,
        ident: &Identity,
        name: &str,
        update: &PersonFieldUpdate,
    ) -> Result<(), OperationError> {
        let PersonFieldUpdate { label, access } = update;
        let previous = self.visible_schema_manifest(ident)?;
        let field = find_field(previous.as_ref(), name).ok_or(OperationError::NoMatchingEntries)?;
        if let Some(label) = label
            .as_ref()
            .filter(|label| field.label.as_ref() != Some(*label))
        {
            self.publish_person_field(ident, previous.as_ref(), name, label)?;
        }
        if let Some(access) = access {
            self.set_person_field_access(ident, &field, *access)?;
        }
        Ok(())
    }

    /// The manifest, for a user who can read it. The others don't learn which fields there are.
    fn visible_schema_manifest(
        &mut self,
        ident: &Identity,
    ) -> Result<Option<DomainSchemaManifest>, OperationError> {
        let domain = self.get_db_domain()?;
        let (can_view, _) = manifest_access(self.get_accesscontrols(), ident, domain)?;
        if !can_view {
            security_access!(name = %ident, "denied ❌ - the user can't read the schema manifest");
            return Err(OperationError::AccessDenied);
        }
        self.domain_schema_manifest()
    }

    fn publish_person_field(
        &mut self,
        ident: &Identity,
        previous: Option<&DomainSchemaManifest>,
        name: &str,
        label: &str,
    ) -> Result<PersonAttribute, OperationError> {
        let edit = DomainSchemaManifest::label_edit(previous, name, label)?;
        self.impersonate_modify(
            &filter!(f_eq(Attribute::Uuid, PVUUID_DOMAIN_INFO.clone())),
            &filter_all!(f_eq(Attribute::Uuid, PVUUID_DOMAIN_INFO.clone())),
            &ModifyList::new_purge_and_set(Attribute::DomainSchemaManifest, Value::new_utf8(edit)),
            ident,
        )?;
        let manifest = self.domain_schema_manifest()?;
        security_info!(
            name = %ident,
            field = name,
            revision = manifest.as_ref().map(DomainSchemaManifest::revision),
            "publishing the label of a custom field"
        );
        find_field(manifest.as_ref(), name).ok_or(OperationError::InvalidState)
    }

    /// Replace the profiles of a field by those for the new access.
    fn set_person_field_access(
        &mut self,
        ident: &Identity,
        field: &PersonAttribute,
        grant: PersonFieldGrant,
    ) -> Result<(), OperationError> {
        // Even if there is nothing to change, because the answer would say so.
        if !can_grant(self.get_accesscontrols(), ident) {
            security_access!(name = %ident, "denied ❌ - the user can't create access control profiles");
            return Err(OperationError::AccessDenied);
        }
        if let Some(group) = grant.group {
            self.ident_search_single(
                ident,
                filter!(f_and!([
                    f_eq(Attribute::Class, EntryClass::Group.into()),
                    f_eq(Attribute::Uuid, PartialValue::Uuid(group))
                ])),
            )?;
        }

        let names = PROFILE_KINDS.map(|kind| PartialValue::new_iname(&profile_name(kind, field)));
        let existing = self.internal_search(filter!(f_and(vec![
            f_eq(Attribute::Class, EntryClass::AccessControlProfile.into()),
            f_or(
                names
                    .into_iter()
                    .map(|name| f_eq(Attribute::Name, name))
                    .collect()
            )
        ])))?;

        // Deleting leaves out what the user can't see, and that would still give access.
        let visible = visible_profiles(self.get_accesscontrols(), ident, &existing)?;
        if visible.len() < existing.len() {
            security_access!(name = %ident, "denied ❌ - the user can't see every old profile");
            return Err(OperationError::AccessDenied);
        }

        let mut wanted = profiles(field, grant);
        let mut old = Vec::new();
        for entry in existing {
            if let Some(index) = wanted
                .iter()
                .position(|profile| is_profile(&entry, profile))
            {
                wanted.swap_remove(index);
            } else {
                old.push(f_eq(Attribute::Uuid, PartialValue::Uuid(entry.get_uuid())));
            }
        }
        if !old.is_empty() {
            let filter = Filter::new_ignore_hidden(f_or(old))
                .validate(self.get_schema())
                .map_err(OperationError::SchemaViolation)?;
            self.delete(&DeleteEvent {
                ident: ident.clone(),
                filter: filter.clone(),
                filter_orig: filter,
            })?;
        }
        if !wanted.is_empty() {
            self.impersonate_create(ident, wanted)?;
        }
        security_info!(
            name = %ident,
            field = %field.name,
            group = ?grant.group,
            own = ?grant.own,
            "setting the access to a custom field"
        );
        Ok(())
    }
}

fn find_field(manifest: Option<&DomainSchemaManifest>, name: &str) -> Option<PersonAttribute> {
    manifest?
        .person_attributes()
        .iter()
        .find(|field| field.name == name)
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const UUID_ADMINISTRATOR: Uuid = uuid!("7c0a0f0e-55aa-4c0e-9d0e-3f5b1d5d0001");
    const UUID_CAROL: Uuid = uuid!("7c0a0f0e-55aa-4c0e-9d0e-3f5b1d5d0002");
    const UUID_DAVE: Uuid = uuid!("7c0a0f0e-55aa-4c0e-9d0e-3f5b1d5d0003");
    const UUID_TEAM: Uuid = uuid!("7c0a0f0e-55aa-4c0e-9d0e-3f5b1d5d0004");
    const UUID_OTHER_TEAM: Uuid = uuid!("7c0a0f0e-55aa-4c0e-9d0e-3f5b1d5d0005");
    const FIELD: &str = "ext_desk";
    const NOBODY: PersonFieldGrant = PersonFieldGrant {
        group: None,
        own: OwnFieldAccess::Hidden,
    };

    fn person(name: &str, uuid: Uuid) -> EntryInitNew {
        entry_init!(
            (Attribute::Class, EntryClass::Object.to_value()),
            (Attribute::Class, EntryClass::Account.to_value()),
            (Attribute::Class, EntryClass::Person.to_value()),
            (Attribute::Name, Value::new_iname(name)),
            (Attribute::Uuid, Value::Uuid(uuid)),
            (Attribute::DisplayName, Value::new_utf8s(name))
        )
    }

    fn group(name: &str, uuid: Uuid) -> EntryInitNew {
        entry_init!(
            (Attribute::Class, EntryClass::Object.to_value()),
            (Attribute::Class, EntryClass::Group.to_value()),
            (Attribute::Name, Value::new_iname(name)),
            (Attribute::Uuid, Value::Uuid(uuid))
        )
    }

    fn create(name: &str, label: &str, access: PersonFieldGrant) -> PersonFieldCreate {
        PersonFieldCreate {
            name: name.to_string(),
            label: label.to_string(),
            access,
        }
    }

    fn add_member(write: &mut QueryServerWriteTransaction<'_>, group: Uuid, member: Uuid) {
        write
            .internal_modify_uuid(
                group,
                &ModifyList::new_append(Attribute::Member, Value::ReferN(member)),
            )
            .unwrap();
    }

    fn unlocked(write: &mut QueryServerWriteTransaction<'_>, uuid: Uuid) -> Identity {
        Identity::from_impersonate_entry_readwrite(write.internal_search_uuid(uuid).unwrap())
    }

    /// A server that can publish, with an administrator of the fields.
    async fn setup(server: &QueryServer) -> QueryServer {
        let origin = url::Url::parse("https://idm.example.com/").unwrap();
        let server = server
            .clone()
            .with_schema_manifest_publisher(Some(origin.clone()), &origin);
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        write
            .internal_create(vec![
                person("administrator", UUID_ADMINISTRATOR),
                person("carol", UUID_CAROL),
                person("dave", UUID_DAVE),
                group("team", UUID_TEAM),
                group("other_team", UUID_OTHER_TEAM),
            ])
            .unwrap();
        add_member(&mut write, UUID_IDM_SCHEMA_ADMINS, UUID_ADMINISTRATOR);
        add_member(
            &mut write,
            UUID_IDM_ACCESS_CONTROL_ADMINS,
            UUID_ADMINISTRATOR,
        );
        add_member(&mut write, UUID_TEAM, UUID_CAROL);
        write.commit().unwrap();
        server
    }

    async fn update(
        server: &QueryServer,
        user: Uuid,
        name: &str,
        label: Option<&str>,
        access: Option<PersonFieldGrant>,
    ) -> Result<(), OperationError> {
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        let ident = unlocked(&mut write, user);
        let update = PersonFieldUpdate {
            label: label.map(str::to_string),
            access,
        };
        write.person_field_update(&ident, name, &update)?;
        write.commit()
    }

    async fn add(
        server: &QueryServer,
        user: Uuid,
        field: PersonFieldCreate,
    ) -> Result<(), OperationError> {
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        let ident = unlocked(&mut write, user);
        write.person_field_create(&ident, &field)?;
        write.commit()
    }

    async fn fields(server: &QueryServer, user: Uuid) -> PersonFields {
        let mut read = server.read().await.unwrap();
        let entry = read.internal_search_uuid(user).unwrap();
        // The answer is the same whether or not the session has privileges.
        let locked = read
            .person_fields(&Identity::from_impersonate_entry_readonly(entry.clone()))
            .unwrap();
        let unlocked = read
            .person_fields(&Identity::from_impersonate_entry_readwrite(entry))
            .unwrap();
        assert_eq!(locked, unlocked);
        locked
    }

    /// The access that the administrator sees, with the names of the other profiles.
    async fn shown_access(
        server: &QueryServer,
    ) -> Option<(Option<Uuid>, OwnFieldAccess, Vec<String>)> {
        fields(server, UUID_ADMINISTRATOR)
            .await
            .fields
            .remove(0)
            .access
            .map(|access| {
                (
                    access.group.map(|group| group.uuid),
                    access.own,
                    access.others,
                )
            })
    }

    /// Whether the user can see and change the field of this person.
    async fn field_access(server: &QueryServer, user: Uuid, target: Uuid) -> (bool, bool) {
        let mut read = server.read().await.unwrap();
        let ident =
            Identity::from_impersonate_entry_readwrite(read.internal_search_uuid(user).unwrap());
        let target = read.internal_search_uuid(target).unwrap();
        let access = read
            .get_accesscontrols()
            .effective_permission_check(&ident, None, &[target])
            .unwrap()
            .remove(0);
        let has = |access: &Access| match access {
            Access::Grant => true,
            Access::Deny => false,
            Access::Allow(attrs) => attrs.contains(&Attribute::from(FIELD)),
        };
        assert_eq!(has(&access.modify_pres), has(&access.modify_rem));
        (has(&access.search), has(&access.modify_pres))
    }

    async fn count_profiles(server: &QueryServer) -> usize {
        let mut read = server.read().await.unwrap();
        read.internal_search(filter!(f_eq(
            Attribute::Class,
            EntryClass::AccessControlProfile.into()
        )))
        .unwrap()
        .len()
    }

    #[qs_test]
    async fn test_person_field_access(server: &QueryServer) {
        let server = setup(server).await;
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        // Carol can look up people, and Dave has high privileges.
        add_member(&mut write, UUID_IDM_PEOPLE_PII_READ, UUID_CAROL);
        write.commit().unwrap();
        let before = count_profiles(&server).await;

        let team = PersonFieldGrant {
            group: Some(UUID_TEAM),
            own: OwnFieldAccess::Hidden,
        };
        add(&server, UUID_ADMINISTRATOR, create(FIELD, "Desk", team))
            .await
            .unwrap();
        assert_eq!(count_profiles(&server).await, before + 2);
        assert_eq!(
            shown_access(&server).await,
            Some((Some(UUID_TEAM), OwnFieldAccess::Hidden, vec![]))
        );
        assert_eq!(
            field_access(&server, UUID_CAROL, UUID_DAVE).await,
            (true, true)
        );
        assert_eq!(
            field_access(&server, UUID_DAVE, UUID_DAVE).await,
            (false, false)
        );
        assert_eq!(
            field_access(&server, UUID_DAVE, UUID_CAROL).await,
            (false, false)
        );

        // Nobody changes the fields of people with high privileges this way, but can read them.
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        add_member(&mut write, UUID_IDM_HIGH_PRIVILEGE, UUID_DAVE);
        write.commit().unwrap();
        assert_eq!(
            field_access(&server, UUID_CAROL, UUID_DAVE).await,
            (true, false)
        );

        // Only what differs is replaced.
        for (own, count, access) in [
            (OwnFieldAccess::Shown, 3, (true, false)),
            (OwnFieldAccess::Changeable, 3, (true, true)),
            (OwnFieldAccess::Hidden, 2, (false, false)),
        ] {
            let grant = PersonFieldGrant { own, ..team };
            update(&server, UUID_ADMINISTRATOR, FIELD, None, Some(grant))
                .await
                .unwrap();
            assert_eq!(count_profiles(&server).await, before + count);
            assert_eq!(field_access(&server, UUID_DAVE, UUID_DAVE).await, access);
            assert_eq!(
                field_access(&server, UUID_DAVE, UUID_CAROL).await,
                (false, false)
            );
            assert_eq!(
                shown_access(&server).await,
                Some((Some(UUID_TEAM), own, vec![]))
            );
        }

        // Another group.
        let grant = PersonFieldGrant {
            group: Some(UUID_OTHER_TEAM),
            own: OwnFieldAccess::Hidden,
        };
        update(&server, UUID_ADMINISTRATOR, FIELD, None, Some(grant))
            .await
            .unwrap();
        assert_eq!(
            field_access(&server, UUID_CAROL, UUID_ADMINISTRATOR).await,
            (false, false)
        );
        assert_eq!(count_profiles(&server).await, before + 2);

        update(&server, UUID_ADMINISTRATOR, FIELD, None, Some(NOBODY))
            .await
            .unwrap();
        assert_eq!(count_profiles(&server).await, before);
        assert_eq!(
            shown_access(&server).await,
            Some((None, OwnFieldAccess::Hidden, vec![]))
        );
    }

    #[qs_test]
    async fn test_person_field_visibility(server: &QueryServer) {
        let server = setup(server).await;
        // Without a field there is nothing to see, but the administrator can add one.
        let empty = fields(&server, UUID_ADMINISTRATOR).await;
        assert!(empty.fields.is_empty());
        assert_eq!(
            empty.publication,
            Some(PersonFieldPublication {
                state: PublicationState::Ready,
                publisher: Some("idm.example.com".to_string()),
                first_label: true,
                can_publish: true,
                can_grant: true,
            })
        );

        let team = PersonFieldGrant {
            group: Some(UUID_TEAM),
            own: OwnFieldAccess::Hidden,
        };
        add(&server, UUID_ADMINISTRATOR, create(FIELD, "Desk", team))
            .await
            .unwrap();
        let shown = fields(&server, UUID_ADMINISTRATOR).await;
        assert!(!shown.publication.unwrap().first_label);

        // The members of the group need the label, and nobody else learns that the field exists.
        let shown = fields(&server, UUID_CAROL).await;
        assert_eq!(shown.publication, None);
        assert_eq!(shown.fields.len(), 1);
        assert_eq!(shown.fields[0].label.as_deref(), Some("Desk"));
        assert_eq!(shown.fields[0].access, None);
        let hidden = PersonFields {
            fields: vec![],
            publication: None,
        };
        assert_eq!(fields(&server, UUID_DAVE).await, hidden);
        assert_eq!(fields(&server, UUID_ANONYMOUS).await, hidden);

        // Until they can see it on their own profile.
        let own = PersonFieldGrant {
            group: None,
            own: OwnFieldAccess::Shown,
        };
        update(&server, UUID_ADMINISTRATOR, FIELD, None, Some(own))
            .await
            .unwrap();
        assert_eq!(fields(&server, UUID_DAVE).await.fields.len(), 1);
        assert_eq!(fields(&server, UUID_ANONYMOUS).await, hidden);

        // Somebody who only manages the manifest does not see who has access.
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        add_member(&mut write, UUID_IDM_SCHEMA_ADMINS, UUID_DAVE);
        write.commit().unwrap();
        let shown = fields(&server, UUID_DAVE).await;
        assert_eq!(shown.fields[0].access, None);
        let publication = shown.publication.unwrap();
        assert!(publication.can_publish && !publication.can_grant);
    }

    /// Dave can see, create and delete the profiles of a field, except for the one that lets the group read.
    #[qs_test]
    async fn test_person_field_hidden_profile(server: &QueryServer) {
        let server = setup(server).await;
        let team = PersonFieldGrant {
            group: Some(UUID_TEAM),
            own: OwnFieldAccess::Shown,
        };
        add(&server, UUID_ADMINISTRATOR, create(FIELD, "Desk", team))
            .await
            .unwrap();
        let uuid = fields(&server, UUID_ADMINISTRATOR).await.fields[0].uuid;

        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        add_member(&mut write, UUID_IDM_SCHEMA_ADMINS, UUID_DAVE);
        add_member(&mut write, UUID_IDM_GROUP_ADMINS, UUID_DAVE);
        add_member(&mut write, UUID_OTHER_TEAM, UUID_DAVE);
        let mut some = entry_init!(
            (
                Attribute::Class,
                EntryClass::AccessControlProfile.to_value()
            ),
            (
                Attribute::Class,
                EntryClass::AccessControlReceiverGroup.to_value()
            ),
            (
                Attribute::Class,
                EntryClass::AccessControlTargetScope.to_value()
            ),
            (Attribute::Class, EntryClass::AccessControlSearch.to_value()),
            (Attribute::Class, EntryClass::AccessControlDelete.to_value()),
            (Attribute::Name, Value::new_iname("some_profiles")),
            (Attribute::Description, Value::new_utf8s("Synthetic")),
            (Attribute::AcpReceiverGroup, Value::ReferN(UUID_OTHER_TEAM)),
            (
                Attribute::AcpTargetScope,
                Value::new_json_filter(ProtoFilter::And(vec![
                    match_class_filter!(EntryClass::AccessControlProfile),
                    ProtoFilter::AndNot(Box::new(ProtoFilter::Eq(
                        Attribute::Name.to_string(),
                        format!("custom_field_read_{uuid}"),
                    ))),
                ])),
            )
        );
        some.add_ava(Attribute::Class, EntryClass::AccessControlCreate.to_value());
        for class in [
            EntryClass::Object,
            EntryClass::AccessControlProfile,
            EntryClass::AccessControlReceiverGroup,
            EntryClass::AccessControlTargetScope,
            EntryClass::AccessControlSearch,
            EntryClass::AccessControlModify,
        ] {
            some.add_ava(Attribute::AcpCreateClass, Value::new_iutf8n(class.into()));
        }
        for attr in PROFILE_ATTRIBUTES
            .iter()
            .chain([&Attribute::Class, &Attribute::Description])
        {
            some.add_ava(Attribute::AcpCreateAttr, Value::new_iutf8n(attr.as_str()));
        }
        for attr in PROFILE_ATTRIBUTES
            .iter()
            .chain([&Attribute::Class, &Attribute::Uuid])
        {
            some.add_ava(Attribute::AcpSearchAttr, Value::new_iutf8n(attr.as_str()));
        }
        write.internal_create(vec![some]).unwrap();
        write.commit().unwrap();

        let before = count_profiles(&server).await;
        assert_eq!(
            update(&server, UUID_DAVE, FIELD, None, Some(NOBODY)).await,
            Err(OperationError::AccessDenied)
        );
        assert_eq!(count_profiles(&server).await, before);
        assert_eq!(
            field_access(&server, UUID_CAROL, UUID_CAROL).await,
            (true, true)
        );

        // Dave does not learn what it permits either.
        assert_eq!(
            update(&server, UUID_DAVE, FIELD, None, Some(team)).await,
            Err(OperationError::AccessDenied)
        );
        // This is not about any other permission.
        add(
            &server,
            UUID_ADMINISTRATOR,
            create("ext_room", "Room", team),
        )
        .await
        .unwrap();
        update(&server, UUID_DAVE, "ext_room", None, Some(NOBODY))
            .await
            .unwrap();
        assert_eq!(count_profiles(&server).await, before);

        // It is the same if the one that Dave can't see is disabled and the only one.
        let named = |kind: &str| {
            let name = PartialValue::new_iname(&format!("custom_field_{kind}_{uuid}"));
            filter!(f_eq(Attribute::Name, name))
        };
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        let disable = ModifyList::new_purge_and_set(Attribute::AcpEnable, Value::Bool(false));
        write.internal_modify(&named("read"), &disable).unwrap();
        write.internal_delete(&named("change")).unwrap();
        write.commit().unwrap();
        assert_eq!(fields(&server, UUID_DAVE).await.fields[0].access, None);
        assert_eq!(
            update(&server, UUID_DAVE, FIELD, None, Some(NOBODY)).await,
            Err(OperationError::AccessDenied)
        );
    }

    #[qs_test]
    async fn test_person_field_denied(server: &QueryServer) {
        let server = setup(server).await;
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        // Dave only has one of the permissions, and Carol the other one.
        add_member(&mut write, UUID_IDM_SCHEMA_ADMINS, UUID_DAVE);
        add_member(&mut write, UUID_IDM_ACCESS_CONTROL_ADMINS, UUID_CAROL);
        write.commit().unwrap();
        let before = count_profiles(&server).await;

        let own = PersonFieldGrant {
            group: None,
            own: OwnFieldAccess::Shown,
        };
        for user in [UUID_DAVE, UUID_CAROL, UUID_ANONYMOUS] {
            assert_eq!(
                add(&server, user, create(FIELD, "Desk", own)).await,
                Err(OperationError::AccessDenied)
            );
        }
        // The field was not published without its access either.
        assert!(fields(&server, UUID_ADMINISTRATOR).await.fields.is_empty());

        add(&server, UUID_ADMINISTRATOR, create(FIELD, "Desk", NOBODY))
            .await
            .unwrap();
        // The user who only grants access does not learn from the answer whether a field exists.
        for name in [FIELD, "ext_unknown"] {
            assert_eq!(
                update(&server, UUID_CAROL, name, Some("Room"), Some(own)).await,
                Err(OperationError::AccessDenied)
            );
        }
        // The user who only publishes does not learn whether there is any access.
        assert_eq!(
            add(&server, UUID_DAVE, create("ext_room", "Room", NOBODY)).await,
            Err(OperationError::AccessDenied)
        );
        assert_eq!(
            update(&server, UUID_DAVE, FIELD, None, Some(NOBODY)).await,
            Err(OperationError::AccessDenied)
        );
        // They change neither if the access is refused.
        assert_eq!(
            update(&server, UUID_DAVE, FIELD, Some("Room"), Some(own)).await,
            Err(OperationError::AccessDenied)
        );
        let shown = fields(&server, UUID_ADMINISTRATOR).await;
        assert_eq!(shown.fields[0].label.as_deref(), Some("Desk"));
        assert_eq!(count_profiles(&server).await, before);
        update(&server, UUID_DAVE, FIELD, Some("Room"), None)
            .await
            .unwrap();
        let shown = fields(&server, UUID_ADMINISTRATOR).await;
        assert_eq!(shown.fields[0].label.as_deref(), Some("Room"));

        // A session without privileges changes nothing.
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        let entry = write.internal_search_uuid(UUID_ADMINISTRATOR).unwrap();
        let locked = Identity::from_impersonate_entry_readonly(entry);
        assert_eq!(
            write.person_field_create(&locked, &create("ext_room", "Room", NOBODY)),
            Err(OperationError::AccessDenied)
        );
        let access = PersonFieldUpdate {
            label: None,
            access: Some(own),
        };
        assert_eq!(
            write.person_field_update(&locked, FIELD, &access),
            Err(OperationError::AccessDenied)
        );
    }

    #[qs_test]
    async fn test_person_field_invalid(server: &QueryServer) {
        let server = setup(server).await;
        add(&server, UUID_ADMINISTRATOR, create(FIELD, "Desk", NOBODY))
            .await
            .unwrap();
        for name in [FIELD, "ext_Desk"] {
            assert_eq!(
                add(&server, UUID_ADMINISTRATOR, create(name, "Other", NOBODY)).await,
                Err(OperationError::AttributeUniqueness(vec![
                    Attribute::DomainSchemaManifest
                ]))
            );
        }
        assert_eq!(
            update(
                &server,
                UUID_ADMINISTRATOR,
                "ext_unknown",
                Some("Desk"),
                None
            )
            .await,
            Err(OperationError::NoMatchingEntries)
        );
        // Neither an unknown entry nor a person is a group.
        for group in [Uuid::new_v4(), UUID_CAROL] {
            let grant = PersonFieldGrant {
                group: Some(group),
                own: OwnFieldAccess::Hidden,
            };
            assert_eq!(
                add(
                    &server,
                    UUID_ADMINISTRATOR,
                    create("ext_room", "Room", grant)
                )
                .await,
                Err(OperationError::NoMatchingEntries)
            );
            assert_eq!(
                update(
                    &server,
                    UUID_ADMINISTRATOR,
                    FIELD,
                    Some("Room"),
                    Some(grant)
                )
                .await,
                Err(OperationError::NoMatchingEntries)
            );
        }

        let long = "x".repeat(65);
        for label in [
            "",
            " ",
            " Desk",
            "Desk ",
            "De\nsk",
            "De\u{7}sk",
            "De\u{2028}sk",
            &long,
        ] {
            assert!(
                matches!(
                    update(&server, UUID_ADMINISTRATOR, FIELD, Some(label), None).await,
                    Err(OperationError::SchemaViolation(_))
                ),
                "{label:?}"
            );
        }
        for name in ["desk", "ext_", "ext_1", "ext_dé", "ext_\u{212a}"] {
            assert!(
                matches!(
                    add(&server, UUID_ADMINISTRATOR, create(name, "Desk", NOBODY)).await,
                    Err(OperationError::SchemaViolation(_))
                ),
                "{name}"
            );
        }
        // Every script counts by characters.
        let longest = "ä".repeat(64);
        update(&server, UUID_ADMINISTRATOR, FIELD, Some(&longest), None)
            .await
            .unwrap();
        let shown = fields(&server, UUID_ADMINISTRATOR).await;
        assert_eq!(shown.fields.len(), 1);
        assert_eq!(shown.fields[0].label.as_deref(), Some(longest.as_str()));

        add(
            &server,
            UUID_ADMINISTRATOR,
            create("ext_Room", "Room", NOBODY),
        )
        .await
        .unwrap();
        let shown = fields(&server, UUID_ADMINISTRATOR).await;
        assert_eq!(shown.fields[1].name, "ext_room");
    }

    /// The largest manifest still fits.
    #[qs_test]
    async fn test_person_field_limit(server: &QueryServer) {
        let server = setup(server).await;
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        let ident = unlocked(&mut write, UUID_ADMINISTRATOR);
        let label = "\u{1f5c4}".repeat(64);
        for number in 0..64 {
            let name = format!("ext_{}{number:02}", "x".repeat(58));
            write
                .person_field_create(&ident, &create(&name, &label, NOBODY))
                .unwrap();
        }
        assert!(matches!(
            write.person_field_create(&ident, &create("ext_more", "More", NOBODY)),
            Err(OperationError::SchemaViolation(_))
        ));
    }

    /// Profiles that somebody made or changed by hand are named, and the user's choice replaces the
    /// changed ones.
    #[qs_test]
    async fn test_person_field_other_profiles(server: &QueryServer) {
        let server = setup(server).await;
        let grant = PersonFieldGrant {
            group: Some(UUID_TEAM),
            own: OwnFieldAccess::Changeable,
        };
        add(&server, UUID_ADMINISTRATOR, create(FIELD, "Desk", grant))
            .await
            .unwrap();
        let field = find_field(
            server
                .read()
                .await
                .unwrap()
                .domain_schema_manifest()
                .unwrap()
                .as_ref(),
            FIELD,
        )
        .unwrap();

        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        let mut by_hand = profile(ProfileKind::Read, &field, UUID_OTHER_TEAM, false);
        by_hand.remove_ava(Attribute::Name);
        by_hand.add_ava(Attribute::Name, Value::new_iname("by_hand"));
        write.internal_create(vec![by_hand]).unwrap();
        // Now the group can also create people with it.
        let changed = profile_name(ProfileKind::Change, &field);
        let own = profile_name(ProfileKind::Own, &field);
        for (name, attr, value) in [
            (
                &changed,
                Attribute::AcpReceiverGroup,
                Value::ReferN(UUID_IDM_ALL_ACCOUNTS),
            ),
            (&own, Attribute::AcpEnable, Value::Bool(false)),
        ] {
            write
                .internal_modify(
                    &filter!(f_eq(Attribute::Name, PartialValue::new_iname(name))),
                    &ModifyList::new_append(attr, value),
                )
                .unwrap();
        }
        write.commit().unwrap();

        // One that is off permits nothing.
        let read = profile_name(ProfileKind::Read, &field);
        assert_eq!(
            shown_access(&server).await,
            Some((
                None,
                OwnFieldAccess::Hidden,
                vec!["by_hand".to_string(), changed, read]
            ))
        );
        update(&server, UUID_ADMINISTRATOR, FIELD, None, Some(grant))
            .await
            .unwrap();
        assert_eq!(
            shown_access(&server).await,
            Some((
                Some(UUID_TEAM),
                OwnFieldAccess::Changeable,
                vec!["by_hand".to_string()]
            ))
        );
        assert_eq!(
            field_access(&server, UUID_DAVE, UUID_CAROL).await,
            (false, false)
        );
    }

    #[qs_test]
    async fn test_person_field_publication_state(server: &QueryServer) {
        let publisher = setup(server).await;
        add(
            &publisher,
            UUID_ADMINISTRATOR,
            create(FIELD, "Desk", NOBODY),
        )
        .await
        .unwrap();

        let origin = url::Url::parse("https://idm.example.com/").unwrap();
        let replica = server.clone().with_schema_manifest_publisher(
            Some(origin),
            &url::Url::parse("https://other.example.com/").unwrap(),
        );
        // The configuration of `server` names no publisher.
        for (server, state) in [
            (&replica, PublicationState::Elsewhere),
            (server, PublicationState::Unset),
        ] {
            let shown = fields(server, UUID_ADMINISTRATOR).await;
            assert_eq!(shown.publication.unwrap().state, state);
            assert_eq!(
                add(
                    server,
                    UUID_ADMINISTRATOR,
                    create("ext_room", "Room", NOBODY)
                )
                .await,
                Err(OperationError::AccessDenied)
            );
            assert_eq!(
                update(server, UUID_ADMINISTRATOR, FIELD, Some("Room"), None).await,
                Err(OperationError::AccessDenied)
            );
            // The access is not part of the manifest.
            for own in [OwnFieldAccess::Shown, OwnFieldAccess::Hidden] {
                let grant = PersonFieldGrant { group: None, own };
                update(server, UUID_ADMINISTRATOR, FIELD, Some("Desk"), Some(grant))
                    .await
                    .unwrap();
            }
        }

        let mut write = publisher.write(duration_from_epoch_now()).await.unwrap();
        write
            .get_be_txn()
            .set_schema_publication_paused(true)
            .unwrap();
        write.commit().unwrap();
        let shown = fields(&publisher, UUID_ADMINISTRATOR).await;
        assert_eq!(shown.publication.unwrap().state, PublicationState::Paused);
        assert!(matches!(
            update(&publisher, UUID_ADMINISTRATOR, FIELD, Some("Room"), None).await,
            Err(OperationError::SchemaViolation(_))
        ));
    }
}
