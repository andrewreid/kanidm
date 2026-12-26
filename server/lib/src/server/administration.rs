//! What a user can administer, so that a client can offer it to them.

use super::{
    access::AccessControlsTransaction, identity::AccessScope, QueryServerReadTransaction,
    QueryServerTransactionPublic,
};
use crate::{be::BackendTransaction, entry::entry_init_fn, prelude::*};
use kanidm_proto::internal::{AdministrationAccess, EntryTypeAccess};

/// The classes of a person that a client creates.
pub const PERSON_CREATE_CLASSES: &[EntryClass] = &[EntryClass::Account, EntryClass::Person];
/// The classes of a group that a client creates.
pub const GROUP_CREATE_CLASSES: &[EntryClass] = &[EntryClass::Group];

impl QueryServerReadTransaction<'_> {
    /// Which types of entries this user can see and create. This is advice to the user, derived
    /// from the same access control profiles that later decide about each operation.
    #[instrument(level = "debug", skip_all)]
    pub fn administration_access(
        &mut self,
        ident: &Identity,
    ) -> Result<AdministrationAccess, OperationError> {
        if !matches!(ident.origin, IdentType::User(_)) {
            return Ok(AdministrationAccess::default());
        }

        Ok(AdministrationAccess {
            person: EntryTypeAccess {
                view: self.can_view_others(ident, EntryClass::Person)?,
                create: self.can_create(
                    ident,
                    PERSON_CREATE_CLASSES,
                    &[
                        (Attribute::Name, Value::new_iname("access_check")),
                        (Attribute::DisplayName, Value::new_utf8s("access_check")),
                    ],
                ),
            },
            group: EntryTypeAccess {
                view: self.can_view_others(ident, EntryClass::Group)?,
                create: self.can_create(
                    ident,
                    GROUP_CREATE_CLASSES,
                    &[(Attribute::Name, Value::new_iname("access_check"))],
                ),
            },
        })
    }

    /// Whether there are entries of this class, other than the user themself, of which the user
    /// can see the name.
    ///
    /// Searching for them instead would load every entry of the class, which exceeds the resource
    /// limits of a user on a large site. This asks the indexes about each profile.
    fn can_view_others(
        &mut self,
        ident: &Identity,
        class: EntryClass,
    ) -> Result<bool, OperationError> {
        let user_uuid = ident.get_uuid();

        let others = Filter::new_ignore_hidden(f_and(vec![
            f_eq(Attribute::Class, class.into()),
            f_andnot(f_eq(Attribute::Uuid, PartialValue::Uuid(user_uuid))),
        ]));

        let managed = Filter::new(f_or(
            ident
                .get_memberof()
                .into_iter()
                .flatten()
                .copied()
                .chain(std::iter::once(user_uuid))
                .map(|uuid| f_eq(Attribute::EntryManagedBy, PartialValue::Refer(uuid)))
                .collect(),
        ));

        let filters = self
            .get_accesscontrols()
            .search_targets(ident, &Attribute::Name)
            .into_iter()
            .map(|(only_managed, target)| {
                let filter = Filter::join_parts_and(others.clone(), target.clone().invalidate());
                if only_managed {
                    Filter::join_parts_and(filter, managed.clone())
                } else {
                    filter
                }
            })
            .collect::<Vec<_>>();

        for filter in filters {
            let filter = filter
                .validate(self.get_schema())
                .map_err(OperationError::SchemaViolation)?;

            let (be_txn, resolve_filter_cache) = self.get_resolve_filter_cache_and_be_txn();
            let filter =
                filter.resolve(ident, Some(be_txn.get_idxmeta_ref()), resolve_filter_cache)?;

            match be_txn.exists(ident.limits(), &filter) {
                Ok(false) => {}
                // If there are too many candidates to look at, then it is likely that one matches.
                Ok(true) | Err(OperationError::ResourceLimit) => return Ok(true),
                Err(err) => return Err(err),
            }
        }

        Ok(false)
    }

    /// Whether the user can create an entry with these classes and attributes. A session without
    /// privileges can create nothing, so this answers for a session that has them.
    fn can_create(
        &self,
        ident: &Identity,
        classes: &[EntryClass],
        attrs: &[(Attribute, Value)],
    ) -> bool {
        let entry = entry_init_fn(
            classes
                .iter()
                .map(|class| (Attribute::Class, class.to_value()))
                .chain(attrs.iter().cloned()),
        );

        self.get_accesscontrols()
            .create_effective_check(&ident.project_with_scope(AccessScope::ReadWrite), &entry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const UUID_PERSON: Uuid = uuid!("a0a1c1a3-3a0c-4b46-9d2a-8f0f8c1d0001");
    const UUID_OTHER_PERSON: Uuid = uuid!("a0a1c1a3-3a0c-4b46-9d2a-8f0f8c1d0002");
    const UUID_TEAM: Uuid = uuid!("a0a1c1a3-3a0c-4b46-9d2a-8f0f8c1d0003");

    const NOTHING: EntryTypeAccess = EntryTypeAccess {
        view: false,
        create: false,
    };
    const VIEW: EntryTypeAccess = EntryTypeAccess {
        view: true,
        create: false,
    };
    const EVERYTHING: EntryTypeAccess = EntryTypeAccess {
        view: true,
        create: true,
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

    /// What the person can administer, after they were added to these groups.
    async fn access_of_member(server: &QueryServer, groups: &[Uuid]) -> AdministrationAccess {
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        for group in [
            UUID_IDM_PEOPLE_ADMINS,
            UUID_IDM_PEOPLE_ON_BOARDING,
            UUID_IDM_SERVICE_DESK,
            UUID_IDM_GROUP_ADMINS,
        ] {
            let modlist = if groups.contains(&group) {
                ModifyList::new_append(Attribute::Member, Value::ReferN(UUID_PERSON))
            } else {
                ModifyList::new_remove(Attribute::Member, PartialValue::Refer(UUID_PERSON))
            };
            write.internal_modify_uuid(group, &modlist).unwrap();
        }
        write.commit().unwrap();

        let mut read = server.read().await.unwrap();
        let entry = read.internal_search_uuid(UUID_PERSON).unwrap();
        // The answer is the same whether or not the session has privileges.
        let locked = read
            .administration_access(&Identity::from_impersonate_entry_readonly(entry.clone()))
            .unwrap();
        let unlocked = read
            .administration_access(&Identity::from_impersonate_entry_readwrite(entry))
            .unwrap();
        assert_eq!(locked, unlocked);
        locked
    }

    #[qs_test]
    async fn test_administration_access(server: &QueryServer) {
        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        write
            .internal_create(vec![person("person", UUID_PERSON)])
            .unwrap();
        write.commit().unwrap();

        // There is nobody to administer yet, but they can be created.
        let access = access_of_member(server, &[UUID_IDM_PEOPLE_ADMINS]).await;
        assert!(access.person.create);

        let mut write = server.write(duration_from_epoch_now()).await.unwrap();
        write
            .internal_create(vec![
                person("other_person", UUID_OTHER_PERSON),
                entry_init!(
                    (Attribute::Class, EntryClass::Object.to_value()),
                    (Attribute::Class, EntryClass::Group.to_value()),
                    (Attribute::Name, Value::new_iname("team")),
                    (Attribute::Uuid, Value::Uuid(UUID_TEAM))
                ),
            ])
            .unwrap();
        write.commit().unwrap();

        for (groups, person, group) in [
            (&[][..], NOTHING, NOTHING),
            (&[UUID_IDM_PEOPLE_ADMINS][..], EVERYTHING, NOTHING),
            (&[UUID_IDM_PEOPLE_ON_BOARDING][..], EVERYTHING, NOTHING),
            (&[UUID_IDM_SERVICE_DESK][..], VIEW, NOTHING),
            (&[UUID_IDM_GROUP_ADMINS][..], NOTHING, EVERYTHING),
            (
                &[UUID_IDM_PEOPLE_ADMINS, UUID_IDM_GROUP_ADMINS][..],
                EVERYTHING,
                EVERYTHING,
            ),
        ] {
            assert_eq!(
                access_of_member(server, groups).await,
                AdministrationAccess { person, group },
                "{groups:?}"
            );
        }

        // Someone who manages a group sees that one, whether they do so in person or as the
        // member of a group.
        for manager in [UUID_PERSON, UUID_IDM_ALL_PERSONS, UUID_OTHER_PERSON] {
            let mut write = server.write(duration_from_epoch_now()).await.unwrap();
            write
                .internal_modify_uuid(
                    UUID_TEAM,
                    &ModifyList::new_purge_and_set(
                        Attribute::EntryManagedBy,
                        Value::Refer(manager),
                    ),
                )
                .unwrap();
            write.commit().unwrap();

            let expected = if manager == UUID_OTHER_PERSON {
                NOTHING
            } else {
                VIEW
            };
            assert_eq!(
                access_of_member(server, &[]).await,
                AdministrationAccess {
                    person: NOTHING,
                    group: expected
                },
                "{manager}"
            );
        }
    }

    #[qs_test]
    async fn test_administration_access_internal(server: &QueryServer) {
        let mut read = server.read().await.unwrap();
        assert_eq!(
            read.administration_access(&Identity::from_internal()),
            Ok(AdministrationAccess::default())
        );
    }
}
