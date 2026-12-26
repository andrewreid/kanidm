//! Durable eligibility observations for dynamic grants. This is a dedicated replicated type,
//! not a session: neither session expiry nor replication tombstone trimming can erase a loss.
use crate::{
    prelude::*,
    schema::SchemaAttribute,
    value::OAuth2DcrState,
    valueset::{DbValueSetV2, ScimResolveStatus},
};

#[derive(Clone, Debug)]
pub struct ValueSetOauth2DcrState {
    state: OAuth2DcrState,
}

impl ValueSetOauth2DcrState {
    pub fn new(state: OAuth2DcrState) -> Box<Self> {
        Box::new(Self { state })
    }

    pub fn from_dbvs2(state: OAuth2DcrState) -> Result<ValueSet, OperationError> {
        if !state.validate() {
            return Err(OperationError::InvalidValueState);
        }
        Ok(Self::new(state))
    }
}

impl ValueSetT for ValueSetOauth2DcrState {
    fn insert_checked(&mut self, value: Value) -> Result<bool, OperationError> {
        let Value::OAuth2DcrState(other) = value else {
            return Err(OperationError::InvalidValueState);
        };
        if !other.validate() {
            return Err(OperationError::InvalidValueState);
        }
        let previous = self.state.clone();
        self.state.merge(&other);
        Ok(previous != self.state)
    }

    // Observations and losses are monotonic evidence. Raw removal and ordinary trimming must
    // not erase them. Generation retirement requires a separately reviewed operation.
    fn clear(&mut self) {}
    fn remove(&mut self, _pv: &PartialValue, _cid: &Cid) -> bool {
        false
    }
    fn purge(&mut self, _cid: &Cid) -> bool {
        false
    }
    fn contains(&self, _pv: &PartialValue) -> bool {
        false
    }
    fn len(&self) -> usize {
        1
    }
    fn syntax(&self) -> SyntaxType {
        SyntaxType::Oauth2DcrState
    }
    fn validate(&self, _schema: &SchemaAttribute) -> bool {
        self.state.validate()
    }
    fn to_proto_string_clone_iter(&self) -> Box<dyn Iterator<Item = String> + '_> {
        Box::new(std::iter::empty())
    }
    fn to_scim_value(&self) -> Option<ScimResolveStatus> {
        None
    }
    fn to_db_valueset_v2(&self) -> DbValueSetV2 {
        DbValueSetV2::Oauth2DcrState(self.state.clone())
    }
    fn to_partialvalue_iter(&self) -> Box<dyn Iterator<Item = PartialValue> + '_> {
        Box::new(std::iter::empty())
    }
    fn to_value_iter(&self) -> Box<dyn Iterator<Item = Value> + '_> {
        Box::new(std::iter::once(Value::OAuth2DcrState(self.state.clone())))
    }
    fn equal(&self, other: &ValueSet) -> bool {
        other
            .as_oauth2_dcr_state()
            .is_some_and(|state| state == &self.state)
    }
    fn merge(&mut self, other: &ValueSet) -> Result<(), OperationError> {
        let other = other
            .as_oauth2_dcr_state()
            .ok_or(OperationError::InvalidValueState)?;
        self.state.merge(other);
        Ok(())
    }
    fn repl_merge_valueset(&self, older: &ValueSet, _trim_cid: &Cid) -> Option<ValueSet> {
        let mut merged = self.clone();
        merged.merge(older).ok()?;
        Some(Box::new(merged))
    }
    fn as_oauth2_dcr_state(&self) -> Option<&OAuth2DcrState> {
        Some(&self.state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value::OAuth2DcrObservation;
    use std::collections::BTreeMap;

    const POLICY: Uuid = uuid!("75f74431-e64a-47eb-9bcd-189970dce299");
    const OTHER_POLICY: Uuid = uuid!("dd57c37d-80b8-4a2d-8558-d9b336b80ca9");
    const A: Uuid = uuid!("93d467f3-2f64-478f-8fb5-61b1c9fab56d");
    const B: Uuid = uuid!("d4034b98-e42f-40a8-a3af-045577c343f9");

    fn observation(
        replica: Uuid,
        at: u64,
        eligible: bool,
        loss: Option<u64>,
    ) -> OAuth2DcrObservation {
        OAuth2DcrObservation {
            at: Cid::new(replica, Duration::from_secs(at)),
            eligible,
            terminal: false,
            loss: loss.map(|at| Cid::new(replica, Duration::from_secs(at))),
        }
    }

    fn state(policy: Uuid, replica: Uuid, value: OAuth2DcrObservation) -> OAuth2DcrState {
        OAuth2DcrState {
            policies: BTreeMap::from([(policy, BTreeMap::from([(replica, value)]))]),
        }
    }

    #[test]
    fn concurrent_losses_merge_without_hiding_smaller_components() {
        let left = state(POLICY, A, observation(A, 100, false, Some(100)));
        let mut right = state(POLICY, B, observation(B, 90, false, Some(90)));
        right.merge(&state(OTHER_POLICY, B, observation(B, 91, true, None)));
        let mut ab = left.clone();
        ab.merge(&right);
        let mut ba = right.clone();
        ba.merge(&left);
        assert_eq!(ab, ba);
        assert_eq!(ab.losses(POLICY).len(), 2);
        assert!(ab.losses(OTHER_POLICY).is_empty());
        let before = ab.clone();
        ab.merge(&before);
        assert_eq!(ab, before);

        // Requalification changes the observation but never removes that replica's loss.
        ab.merge(&state(POLICY, A, observation(A, 110, true, Some(100))));
        ab.merge(&left);
        assert!(ab.policies[&POLICY][&A].eligible);
        assert_eq!(ab.losses(POLICY), before.losses(POLICY));
    }

    #[test]
    fn losses_survive_storage_replication_trimming_and_raw_removal() {
        let state = state(POLICY, A, observation(A, 10, true, Some(5)));
        let mut values: ValueSet = ValueSetOauth2DcrState::new(state.clone());
        let stored = serde_json::to_string(&values.to_db_valueset_v2()).unwrap();
        let decoded = serde_json::from_str(&stored).unwrap();
        let restored = crate::valueset::from_db_valueset_v2(decoded).unwrap();
        assert_eq!(restored.as_oauth2_dcr_state(), Some(&state));
        let trim = Cid::new(A, Duration::from_secs(10000));
        values.trim(&trim);
        values.clear();
        assert!(!values.purge(&trim));
        assert!(!values.remove(&PartialValue::Uuid(POLICY), &trim));
        let merged = restored.repl_merge_valueset(&values, &trim).unwrap();
        assert_eq!(merged.as_oauth2_dcr_state(), Some(&state));
        assert_eq!(values.as_oauth2_dcr_state(), Some(&state));
    }

    #[test]
    fn first_incomplete_observation_never_invents_permanent_loss() {
        let mut observed = state(POLICY, A, observation(A, 10, true, None));
        observed.observe(POLICY, Cid::new(B, Duration::from_secs(20)), false, false);
        assert!(observed.losses(POLICY).is_empty());
        observed.observe(POLICY, Cid::new(B, Duration::from_secs(21)), true, false);
        assert!(observed.losses(POLICY).is_empty());
        observed.observe(POLICY, Cid::new(B, Duration::from_secs(22)), false, false);
        assert_eq!(
            observed.losses(POLICY),
            BTreeMap::from([(B, Cid::new(B, Duration::from_secs(22)))])
        );
        // Repeated writes while still ineligible do not create another loss.
        observed.observe(POLICY, Cid::new(B, Duration::from_secs(23)), false, false);
        assert_eq!(
            observed.policies[&POLICY][&B].at,
            Cid::new(B, Duration::from_secs(22))
        );
    }

    #[test]
    fn confirmed_lifecycle_records_loss_even_on_first_incomplete_view() {
        let mut observed = state(POLICY, A, observation(A, 10, true, None));
        observed.observe(POLICY, Cid::new(B, Duration::from_secs(20)), false, true);
        let losses = observed.losses(POLICY);
        assert_eq!(
            losses,
            BTreeMap::from([(B, Cid::new(B, Duration::from_secs(20)))])
        );
        observed.observe(POLICY, Cid::new(B, Duration::from_secs(21)), true, false);
        assert_eq!(observed.losses(POLICY), losses);
        observed.observe(POLICY, Cid::new(B, Duration::from_secs(22)), false, true);
        assert_eq!(
            observed.losses(POLICY)[&B],
            Cid::new(B, Duration::from_secs(22))
        );
    }

    #[test]
    fn malformed_replica_loss_evidence_is_rejected() {
        let invalid = state(POLICY, A, observation(B, 10, false, Some(5)));
        assert!(ValueSetOauth2DcrState::from_dbvs2(invalid).is_err());
        let invalid = state(POLICY, A, observation(A, 10, false, Some(11)));
        assert!(ValueSetOauth2DcrState::from_dbvs2(invalid).is_err());
    }
}
