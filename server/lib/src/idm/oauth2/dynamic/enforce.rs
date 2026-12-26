//! Record each replica's effective eligibility transitions independently of visible grants.
//! A last-path loss survives re-addition, late grants and concurrent losses at other replicas.
//! Missing local observation establishes a baseline, never a permanent loss inferred from lag.
use super::*;
use crate::{migration_data::oauth2_dcr::ELIGIBILITY_STATE, value::OAuth2DcrState};

const MAX_DIRECT_LOOKUPS: usize = 128;

fn state(person: &EntrySealedCommitted) -> OAuth2DcrState {
    person
        .get_ava_set(Attribute::from(ELIGIBILITY_STATE))
        .and_then(|vs| vs.as_oauth2_dcr_state())
        .cloned()
        .unwrap_or_default()
}

/// Exact causal equality is required for use. A grant with observations ahead of this replica
/// is temporarily unusable; it must not be terminally revoked merely because evidence is missing.
pub(super) fn eligibility_matches(
    person: &EntrySealedCommitted,
    grant: &OAuth2DynamicGrant,
) -> bool {
    let Some(observed) = person
        .get_ava_set(Attribute::from(ELIGIBILITY_STATE))
        .and_then(|vs| vs.as_oauth2_dcr_state())
    else {
        return false;
    };
    observed.policies.contains_key(&grant.generation)
        && grant
            .eligibility
            .as_ref()
            .is_some_and(|approved| *approved == observed.losses(grant.generation))
}

pub(super) fn eligibility_at_approval(
    person: &EntrySealedCommitted,
    policy: Uuid,
    replica: Uuid,
) -> Option<BTreeMap<Uuid, Cid>> {
    let observed = person
        .get_ava_set(Attribute::from(ELIGIBILITY_STATE))?
        .as_oauth2_dcr_state()?;
    // This replica must have accounted for its own complete earlier eligibility view. A fresh
    // consent cannot recreate missing loss history or establish it from the presented grant.
    observed
        .policies
        .get(&policy)?
        .get(&replica)?
        .eligible
        .then(|| observed.losses(policy))
}

fn has_new_loss(state: &OAuth2DcrState, grant: &OAuth2DynamicGrant) -> bool {
    let Some(approved) = &grant.eligibility else {
        return true;
    };
    state
        .losses(grant.generation)
        .iter()
        .any(|(replica, loss)| approved.get(replica).is_none_or(|previous| previous < loss))
}

impl QueryServerWriteTransaction<'_> {
    /// A valueset join can add lower-CID components without changing the winning attribute CID.
    /// Republish both newly learned content and local content hidden by a winning incoming
    /// subset's CID. An identical complete resupply satisfies neither condition.
    pub(crate) fn track_dynamic_eligibility_joins(
        &mut self,
        before: &[Arc<EntrySealedCommitted>],
        after: &[EntrySealedCommitted],
        incoming: &BTreeMap<Uuid, (Cid, OAuth2DcrState)>,
    ) {
        if !installed(self) {
            return;
        }
        let attr = Attribute::from(ELIGIBILITY_STATE);
        for (before, after) in before.iter().zip(after) {
            let Some(joined) = after
                .get_ava_set(&attr)
                .and_then(|value| value.as_oauth2_dcr_state())
            else {
                continue;
            };
            let learned = Some(joined)
                != before
                    .get_ava_set(&attr)
                    .and_then(|value| value.as_oauth2_dcr_state());
            let hidden_by_incoming =
                incoming
                    .get(&after.get_uuid())
                    .is_some_and(|(cid, supplied)| {
                        after.get_changestate().get_attr_cid(&attr) == Some(cid)
                            && joined != supplied
                    });
            if learned || hidden_by_incoming {
                self.dynamic_eligibility_joins.insert(after.get_uuid());
            }
        }
    }

    pub(crate) fn revoke_lost_dynamic_grants(&mut self) -> Result<(), OperationError> {
        if self.changed_uuid.is_empty() || !installed(self) {
            return Ok(());
        }
        // A disabled/recycled known policy is final. A missing policy is only missing evidence.
        let entries = self.internal_search(filter_all!(f_eq(
            Attribute::Class,
            PartialValue::new_iutf8(REGISTRATION)
        )))?;
        if entries.is_empty() {
            return Ok(());
        }
        let policies: BTreeMap<Uuid, Option<Policy>> = entries
            .iter()
            .map(|entry| (entry.get_uuid(), Policy::from_entry(entry)))
            .collect();
        let filter = if self.changed_uuid.len() > MAX_DIRECT_LOOKUPS
            || policies
                .keys()
                .any(|policy| self.changed_uuid.contains(policy))
        {
            // People without a grant still need a baseline before a future last-path loss.
            vec![f_eq(Attribute::Class, EntryClass::Person.into())]
        } else {
            self.changed_uuid
                .iter()
                .map(|uuid| f_eq(Attribute::Uuid, PartialValue::Uuid(*uuid)))
                .collect()
        };
        let people = self.internal_search(filter_all!(f_or(filter)))?;
        let attr = Attribute::from(ELIGIBILITY_STATE);
        if let Some(observed) = people
            .iter()
            .map(|person| {
                let entry_floor = *person.get_changestate().get_max_cid();
                person
                    .get_ava_set(&attr)
                    .and_then(|value| value.as_oauth2_dcr_state())
                    .and_then(OAuth2DcrState::max_cid)
                    .map_or(entry_floor, |state_floor| entry_floor.max(state_floor))
            })
            .max()
        {
            // No final state or session-revocation write may move an affected attribute back,
            // and the forwarding stamp must also cover the encoded observations and losses.
            self.advance_cid_past(&observed);
        }
        let cid = *self.get_cid();
        let mut changes = Vec::new();
        for person in people {
            if !person.has_class(&EntryClass::Person) {
                continue;
            }
            let mut observed = state(&person);
            let previous = observed.clone();
            let is_live = person.mask_recycled_ts().is_some();
            for (generation, policy) in &policies {
                // The policy itself is durable terminal evidence. Do not create per-person
                // state for a retired generation that this person never observed.
                if policy.is_none() && !observed.policies.contains_key(generation) {
                    continue;
                }
                let eligible = is_live
                    && policy
                        .as_ref()
                        .is_some_and(|policy| policy.is_eligible(&person));
                // Do not fill the directory with observations for people who have never been
                // eligible. Existing remote state still needs a local baseline after refresh.
                let terminal = !is_live || policy.is_none();
                if !eligible && !terminal && !observed.policies.contains_key(generation) {
                    continue;
                }
                observed.observe(*generation, cid, eligible, terminal);
            }
            let lost: BTreeSet<PartialValue> = person.get_ava_as_oauth2session_map(Attribute::OAuth2Session)
                .into_iter().flat_map(|sessions| sessions.iter())
                .filter(|(_, session)| !matches!(session.state, SessionState::RevokedAt(_)))
                .filter_map(|(id, session)| session.dynamic.as_deref().map(|grant| (id, grant)))
                .filter(|(_, grant)| has_new_loss(&observed, grant) || match policies.get(&grant.generation) {
                    Some(Some(_)) => !is_live,
                    Some(None) => true,
                    None => false,
                })
                .map(|(id, grant)| {
                    let reason = if grant.eligibility.is_none() { "incomplete_approval" }
                        else if !is_live { "person_recycled" }
                        else if policies.get(&grant.generation).is_some_and(Option::is_none) { "policy_disabled" }
                        else { "new_durable_loss" };
                    security_info!(person = %person.get_uuid(), grant = %id, registration = %grant.registration,
                        generation = %grant.generation, reason, "Revoked a dynamic grant after checking durable approval state");
                    PartialValue::Refer(*id)
                }).collect();
            let republish = self.dynamic_eligibility_joins.contains(&person.get_uuid());
            if observed != previous || republish || !lost.is_empty() {
                let mut changed = person.as_ref().clone().invalidate(cid, self.trim_cid());
                if observed != previous || republish {
                    changed.add_ava(
                        Attribute::from(ELIGIBILITY_STATE),
                        Value::OAuth2DcrState(observed),
                    );
                }
                if !lost.is_empty() {
                    changed.remove_avas(Attribute::OAuth2Session, &lost);
                }
                changes.push((person, changed));
            }
        }
        self.internal_apply_writable(changes)
    }
}
