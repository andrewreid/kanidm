use super::storage::{Assignment, Handover, Health, Outcome};
use super::*;
use kanidm_proto::scim_outbound as proto;

/// This has no names, logins or provider identifiers, so it needs no more than status access.
fn health(config: &Config, health: &Health, records: &BTreeMap<Uuid, Assignment>) -> proto::Health {
    let handover = health.handover(config, !records.is_empty());
    proto::Health {
        seen_at: health.seen_at,
        completed_at: health.completed_at,
        held: health.held,
        unresolved: health.unresolved,
        suspension_due_since: records
            .values()
            .filter(|row| row.pending_suspension())
            .filter_map(|row| row.suspension_due_at)
            .min(),
        failure: health.failure.as_ref().map(|failure| proto::Failure {
            reason: failure.reason,
            since: failure.first_at,
            quarantined_until: failure.quarantine.as_ref().map(|found| found.next_check_at),
        }),
        recovery_required: config.designation.is_some() && handover == Handover::Required,
        drained: handover == Handover::Drained,
    }
}

fn observation(row: &Assignment) -> Observation<'_> {
    let provider = match (row.attempts.last().map(|a| &a.outcome), &row.confirmed) {
        (Some(Outcome::Uncertain | Outcome::Unverified { .. }), _)
            if row.inactive_observed_at.is_none() =>
        {
            Provider::Uncertain
        }
        (_, Some(user)) if user.active.is_some() => Provider::User {
            id: &user.id,
            login: &user.login,
            display_name: user.display_name.as_deref(),
            active: user.active == Some(true),
            aliases: Some(&user.aliases),
        },
        _ => Provider::Incomplete,
    };
    Observation {
        link: row.link(),
        provider,
    }
}

#[derive(PartialEq, Eq)]
pub(super) enum RuleVisibility {
    Hidden,
    SavedOnly,
    Visible,
}

impl Target {
    /// A configure operator can review a saved direct assignment after purge.
    /// Only status and enable pass assignment history. Neither a filtered lookup
    /// nor absence alone proves removal, and alias selectors still need access.
    pub(super) fn rule_visibility<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        ident: &Identity,
        records: Option<&BTreeMap<Uuid, Assignment>>,
    ) -> RuleVisibility {
        if !self.visible(RULES) {
            return RuleVisibility::Hidden;
        }
        let mut visibility = RuleVisibility::Visible;
        for (rule, config) in &self.config.rules {
            if !self.permissions.allows_rule(config)
                || alias_sources(config).any(|source| source_access(tx, ident, *source).is_err())
            {
                return RuleVisibility::Hidden;
            }
            for &source in &config.sources {
                if source_access(tx, ident, source).is_ok() {
                    continue;
                }
                let Source::Person(person) = source else {
                    return RuleVisibility::Hidden;
                };
                let id = assignment_id(self.config.id, person, *rule);
                let removed = records
                    .and_then(|rows| rows.get(&id))
                    .is_some_and(Assignment::confirmed_removal);
                // Include recycled entries and tombstones. An impersonated
                // search alone cannot distinguish purge from a hidden person.
                let any_state = filter_all!(f_eq(Attribute::Uuid, PartialValue::Uuid(person)));
                if !self.can(CONFIGURE)
                    || !removed
                    || !matches!(tx.internal_exists(&any_state), Ok(false))
                {
                    return RuleVisibility::Hidden;
                }
                visibility = RuleVisibility::SavedOnly;
            }
        }
        visibility
    }

    pub(super) fn status<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        ident: &Identity,
    ) -> Result<Reply> {
        let records = Config::assignments(tx, self.config.id)?;
        let visibility = self.rule_visibility(tx, ident, Some(&records));
        let visible = visibility == RuleVisibility::Visible;
        let reviewable = visibility != RuleVisibility::Hidden;
        let access = EffectiveAccess {
            configure: reviewable && self.can(CONFIGURE),
            endpoint: self.can(CONFIGURE) && self.can(CREDENTIAL) && self.can(DESIGNATE),
            group: visible && self.can(RULES) && self.can(GROUP),
            routing: visible && self.can(RULES) && self.can(ROUTING),
            display: visible && self.can(RULES) && self.can(DISPLAY),
            designate: self.can(DESIGNATE),
            credential: self.can(CREDENTIAL),
            rules: visible && self.can(RULES),
            assign: visible && self.can(ASSIGN),
            retry: visible && self.can(RETRY),
        };
        Ok(Reply::Status(Box::new(Status {
            destination: self.config.id,
            revision: self.config.revision,
            enabled: self.config.enabled,
            paused: self.config.paused,
            local_replica: None,
            local_activation: kanidm_proto::scim_outbound::LocalActivation::Unavailable,
            last_credential_test: None,
            configured: self.config.configured(),
            endpoint: (self.can(CONFIGURE) || self.can(CREDENTIAL))
                .then(|| self.config.endpoint.clone()),
            policy: visible.then(|| self.config.policy.clone()),
            designation: self.config.designation,
            loss_threshold: self.config.loss_threshold,
            pending_suspensions: records
                .values()
                .filter(|row| row.pending_suspension())
                .count(),
            outstanding: records
                .values()
                .filter(|row| row.completed_revision != Some(row.revision))
                .count(),
            health: health(&self.config, &Health::read(tx, self.config.id)?, &records),
            access,
            rules: reviewable.then(|| self.config.rules.clone()),
        })))
    }

    pub(super) fn explain<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        ident: &Identity,
        person: Uuid,
        now: Duration,
    ) -> Result<Reply> {
        let Ok(access) = source_access(tx, ident, Source::Person(person)) else {
            return Ok(Reply::Explanation(None));
        };
        // Even a predicted action can disclose a protected value. Suppress the
        // whole derived decision if any participating input is hidden.
        if !review::scope_visible(&access)
            || self.rule_visibility(tx, ident, None) != RuleVisibility::Visible
            || !self
                .config
                .rules
                .values()
                .all(|r| review::mapping_visible(&access, r))
        {
            return Ok(Reply::Explanation(None));
        }
        let person = tx.internal_search_uuid(person)?;
        let records = Config::assignments(tx, self.config.id)?;
        let domains = self.domains();
        let dest = Destination {
            id: self.config.id,
            policy: self.policy(&domains),
            observations: records
                .iter()
                .map(|(id, row)| (*id, observation(row)))
                .collect(),
            // Local history is not a complete provider inventory.
            claims: None,
        };
        let mut policy = Revalidation::new(&self.config, now);
        let inputs: Vec<_> = self
            .config
            .rules
            .keys()
            .map(|id| policy.inputs(tx, *id, &person))
            .collect();
        let rules: Vec<_> = self
            .config
            .rules
            .iter()
            .zip(&inputs)
            .map(|((id, config), inputs)| inputs.rule(*id, config))
            .collect();
        let results = dest.evaluate(now, rules.iter().map(|r| (Person::Committed(&person), r)));
        let rows = results
            .into_iter()
            .map(|(id, result)| {
                let record = records.get(&id);
                let observed_at = record.and_then(|row| {
                    row.inactive_observed_at.or_else(|| {
                        row.attempts
                            .iter()
                            .rev()
                            .find(|attempt| matches!(attempt.outcome, Outcome::Confirmed(_)))
                            .and_then(|attempt| attempt.observed_at)
                    })
                });
                Explanation {
                    rule: result.rule,
                    assignment: id,
                    eligibility: result.eligibility,
                    paths: result.paths,
                    action: result.action,
                    issues: result.issues,
                    warnings: result.warnings,
                    desired_aliases: result.aliases.rendered(),
                    primary_difference: result.primary_difference,
                    observed_at,
                    outstanding: record.is_some_and(|r| r.completed_revision != Some(r.revision)),
                }
            })
            .collect();
        Ok(Reply::Explanation(Some(rows)))
    }
}
