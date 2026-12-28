use super::*;
use crate::idm::scim_outbound::{mapping, mapping::DomainPattern, policy};
use kanidm_proto::scim_outbound::UsernameFormat;

impl Config {
    /// Preview and commit must interpret a replacement list the same way.
    pub(in crate::idm::scim_outbound) fn review_domains<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        domains: &BTreeSet<String>,
    ) -> Result<(AddressPolicy, BTreeSet<String>)> {
        let canonical = |values: &BTreeSet<String>| {
            values
                .iter()
                .map(|domain| domain.to_ascii_lowercase())
                .collect::<BTreeSet<_>>()
        };
        let proposed = AddressPolicy {
            allowed_domains: canonical(domains),
            ..self.policy.clone()
        };
        if proposed.username_format != UsernameFormat::Email
            || !policy::valid_configuration(&proposed)
        {
            return Err(OperationError::InvalidValueState);
        }
        if proposed.allowed_domains == canonical(&self.policy.allowed_domains) {
            return Err(OperationError::EmptyRequest);
        }
        let blocked = self.blocked_domain_removals(tx, &proposed)?;
        Ok((proposed, blocked))
    }

    /// Identify live mappings and retained addresses the policy would newly exclude.
    fn blocked_domain_removals<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        proposed: &AddressPolicy,
    ) -> Result<BTreeSet<String>> {
        // An empty contacts list allows all email domains. A first explicit
        // list needs to check all addresses, including previously implicit ones.
        if proposed.allowed_domains.is_empty() {
            return Ok(BTreeSet::new());
        }
        let removed: Option<BTreeSet<_>> =
            (self.policy.manages_aliases() || !self.policy.allowed_domains.is_empty()).then(|| {
                self.policy
                    .allowed_domains
                    .iter()
                    .filter(|domain| !policy::allows_domain(proposed, domain))
                    .map(|domain| domain.to_ascii_lowercase())
                    .collect()
            });
        if removed.as_ref().is_some_and(BTreeSet::is_empty) {
            return Ok(BTreeSet::new());
        }
        let newly_excludes = |domain: &str| match &removed {
            Some(removed) => removed.contains(domain),
            None => !policy::allows_domain(proposed, domain),
        };

        let records = Self::assignments(tx, self.id)?;
        self.check_domain_history(tx, !records.is_empty())?;
        let mut blockers = BTreeSet::new();
        for pattern in self
            .rules
            .values()
            .filter(|rule| !rule.retired)
            .flat_map(mapping::domain_patterns)
        {
            match pattern? {
                DomainPattern::Fixed(domain) => {
                    if newly_excludes(&domain) {
                        blockers.insert(domain);
                    }
                }
                DomainPattern::Dynamic(pattern) => {
                    // A dynamic domain cannot be confined to the first explicit list.
                    let removed = removed.as_ref().ok_or(OperationError::InvalidState)?;
                    blockers.extend(
                        removed
                            .iter()
                            .filter(|domain| pattern.is_match(domain))
                            .cloned(),
                    );
                }
            }
        }
        blockers.extend(
            records
                .values()
                .flat_map(Assignment::address_domains)
                .map(str::to_ascii_lowercase)
                .filter(|domain| newly_excludes(domain)),
        );
        Ok(blockers)
    }

    fn check_domain_history<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        history: bool,
    ) -> Result<()> {
        // Without a current designation this replica cannot distinguish a new
        // destination from a lagging view of a writer designated elsewhere.
        let designation = self.designation.ok_or(OperationError::InvalidState)?;
        let health = Health::read(tx, self.id)?;
        if health.restored
            || health.unresolved != 0
            || health
                .failure
                .as_ref()
                .is_some_and(|failure| failure.reason == FailureReason::IncompleteAddresses)
        {
            return Err(OperationError::InvalidState);
        }

        let handover = health.handover(self, history);
        if handover == Handover::Drained
            || (handover != Handover::Required && designation.replica == tx.local_server_uuid())
        {
            Ok(())
        } else {
            Err(OperationError::InvalidState)
        }
    }
}
