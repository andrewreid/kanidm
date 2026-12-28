use super::storage::{Assignment, Health, Outcome};
use super::view::{observation, RuleVisibility};
use super::*;
use crate::server::scim_outbound::Snapshot;
use kanidm_proto::scim_outbound::{
    Action, AssignmentRef, Details, FailedAttempt, HeldAccount, HeldAccounts, HeldReason, Issue,
    PendingSuspension, UnlinkedAccount,
};

/// How much of a person the caller sees in the directory.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Sight {
    Hidden,
    /// Only that the person exists, which is enough to say who an account belongs to.
    Entry,
    /// Everything that derived assignment state can disclose, such as eligibility and the values
    /// that the rules use.
    Inputs,
}

/// Remembers what the caller sees, because one person can be in every section.
struct Viewer<'t> {
    target: &'t Target,
    ident: &'t Identity,
    people: BTreeMap<Uuid, Sight>,
}

impl Viewer<'_> {
    fn sight<'a>(&mut self, tx: &mut impl QueryServerTransaction<'a>, person: Uuid) -> Sight {
        *self.people.entry(person).or_insert_with(|| {
            let rules = &self.target.config.rules;
            match source_access(tx, self.ident, Source::Person(person)) {
                Ok(access)
                    if review::scope_visible(&access)
                        && rules
                            .values()
                            .all(|rule| review::mapping_visible(&access, rule)) =>
                {
                    Sight::Inputs
                }
                Ok(_) => Sight::Entry,
                Err(_) => Sight::Hidden,
            }
        })
    }

    /// Derived assignment state can disclose eligibility or mapped values.
    fn sees_assignment<'a>(
        &mut self,
        tx: &mut impl QueryServerTransaction<'a>,
        (person, rule): (Uuid, Uuid),
        row: Option<&Assignment>,
    ) -> bool {
        self.target.config.rules.contains_key(&rule)
            && match self.sight(tx, person) {
                Sight::Inputs => true,
                Sight::Entry => false,
                Sight::Hidden => row.is_some_and(|row| {
                    row.person == person && row.rule == rule && self.target.saved_removal(tx, row)
                }),
            }
    }
}

/// The last request, if its outcome is why the writer waits.
fn failed_attempt(row: &Assignment) -> Option<FailedAttempt> {
    let last = row.attempts.last()?;
    match last.outcome {
        // A later change of the account is sent whatever became of this request.
        Outcome::Rejected { status, .. } if last.revision == row.revision => {
            Some(FailedAttempt::Refused(status))
        }
        Outcome::Uncertain | Outcome::Unverified { .. } if row.inactive_observed_at.is_none() => {
            Some(FailedAttempt::Unknown)
        }
        _ => None,
    }
}

impl Target {
    /// Only confirmed history and authoritative absence allow a saved person
    /// UUID to be read without current visibility of that person.
    pub(super) fn saved_removal<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        row: &Assignment,
    ) -> bool {
        self.can(CONFIGURE)
            && row.destination == self.config.id
            && row.confirmed_removal()
            && matches!(
                tx.internal_exists(&filter_all!(f_eq(
                    Attribute::Uuid,
                    PartialValue::Uuid(row.person)
                ))),
                Ok(false)
            )
    }

    pub(super) fn details<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        ident: &Identity,
        now: Duration,
    ) -> Result<Reply> {
        if !self.visible(RULES) {
            return Ok(Reply::Details(None));
        }
        let snapshot = Snapshot::read_at(tx, self.config.id, now)?;
        let visibility = self.rule_visibility(tx, ident, Some(&snapshot.assignments));
        if visibility == RuleVisibility::Hidden {
            return Ok(Reply::Details(None));
        }
        let mut viewer = Viewer {
            target: self,
            ident,
            people: BTreeMap::new(),
        };
        let (outstanding, pending_suspensions) = visibility
            .can_enable()
            .then(|| self.outstanding(tx, &mut viewer, &snapshot))
            .flatten()
            .unzip();
        // A resource with no current candidate can still refer to a former assignment.
        let health = &snapshot.health;
        let wanted = health
            .held_ids
            .iter()
            .flatten()
            .copied()
            .chain(
                health
                    .unlinked
                    .iter()
                    .flatten()
                    .map(|user| user.external_id),
            )
            .filter(|id| snapshot.candidate(id).is_none())
            .collect();
        let correlated = snapshot.correlate(tx, &wanted)?;
        let unresolved = visibility
            .can_enable()
            .then(|| self.unresolved(tx, &mut viewer, &snapshot, &correlated))
            .flatten();
        let explained = visibility == RuleVisibility::Visible;
        let held = self.held(tx, &mut viewer, &snapshot, &correlated, explained)?;
        Ok(Reply::Details(Some(Details {
            revision: self.config.revision,
            outstanding,
            pending_suspensions,
            held,
            unresolved,
        })))
    }

    /// Any hidden row withholds both lists.
    fn outstanding<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        viewer: &mut Viewer<'_>,
        snapshot: &Snapshot,
    ) -> Option<(Vec<AssignmentRef>, Vec<PendingSuspension>)> {
        let mut outstanding = Vec::new();
        let mut pending_suspensions = Vec::new();
        for (&assignment, row) in &snapshot.assignments {
            if row.completed_revision == Some(row.revision) {
                continue;
            }
            let Assignment { person, rule, .. } = *row;
            if !viewer.sees_assignment(tx, (person, rule), Some(row)) {
                return None;
            }
            outstanding.push(AssignmentRef {
                assignment,
                person,
                rule,
            });
            if row.pending_suspension() {
                pending_suspensions.push(PendingSuspension {
                    assignment,
                    person,
                    rule,
                    due_since: row.suspension_due_at,
                });
            }
        }
        Some((outstanding, pending_suspensions))
    }

    /// Any User that refers to a hidden person withholds this list.
    fn unresolved<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        viewer: &mut Viewer<'_>,
        snapshot: &Snapshot,
        correlated: &BTreeMap<Uuid, (Uuid, Uuid)>,
    ) -> Option<Vec<UnlinkedAccount>> {
        let users = self
            .unlinked(&snapshot.health)
            .filter(|_| self.can(CONFIGURE))?;
        // An edited external ID does not break the link by provider ID.
        let mut linked = BTreeMap::<_, Vec<_>>::new();
        if !users.is_empty() {
            for (&assignment, row) in &snapshot.assignments {
                if let Some(link) = row.link() {
                    linked.entry(link.provider_id).or_default().push(assignment);
                }
            }
        }
        // Nobody is disclosed by an identifier that belongs to nobody.
        let mut is_visible = |assignment: &Uuid| {
            snapshot
                .candidate(assignment)
                .or_else(|| correlated.get(assignment).copied())
                .is_none_or(|subject| {
                    viewer.sees_assignment(tx, subject, snapshot.assignments.get(assignment))
                })
        };
        users
            .iter()
            .all(|user| {
                is_visible(&user.external_id)
                    && linked
                        .get(user.provider_id.as_str())
                        .is_none_or(|ids| ids.iter().all(&mut is_visible))
            })
            .then(|| users.clone())
    }

    fn unlinked<'h>(&self, health: &'h Health) -> Option<&'h Vec<UnlinkedAccount>> {
        health.unlinked.as_ref().filter(|users| {
            health.detail_revision == Some(self.config.revision) && users.len() == health.unresolved
        })
    }

    /// Whoever sees a person here may know that their account is held. The other accounts are
    /// only counted, so that nobody hides the rest.
    fn held<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        viewer: &mut Viewer<'_>,
        snapshot: &Snapshot,
        correlated: &BTreeMap<Uuid, (Uuid, Uuid)>,
        explained: bool,
    ) -> Result<HeldAccounts> {
        let health = &snapshot.health;
        if health.detail_revision != Some(self.config.revision) {
            return Ok(HeldAccounts::NotReported);
        }
        let ids = match &health.held_ids {
            Some(ids) if ids.len() == health.held => ids,
            None if health.held > 0 => return Ok(HeldAccounts::TooMany),
            _ => return Ok(HeldAccounts::NotReported),
        };
        // Reading must not depend on whether the session is unlocked.
        let configure = DestinationAccess::load(
            tx,
            &viewer.ident.project_with_scope(AccessScope::ReadWrite),
            self.config.id,
        )?
        .can(CONFIGURE);

        let mut accounts = Vec::new();
        let mut hidden = 0;
        for &assignment in ids {
            let subject = snapshot
                .candidate(&assignment)
                .or_else(|| correlated.get(&assignment).copied());
            let subject = match subject {
                Some((person, _)) if viewer.sight(tx, person) != Sight::Hidden => subject,
                // Only this right shows an account of nobody in the directory.
                Some((person, _)) if configure && snapshot.is_purged(&person) => None,
                None if configure => None,
                _ => {
                    hidden += 1;
                    continue;
                }
            };
            let (person, rule) = subject.unzip();
            accounts.push(HeldAccount {
                assignment,
                person,
                rule,
                reason: None,
            });
        }
        if explained {
            self.explain_held(tx, viewer, snapshot, &mut accounts, configure)?;
        }
        Ok(HeldAccounts::Listed { accounts, hidden })
    }

    /// Fill in the reasons that the caller may see, from one evaluation of all these accounts.
    fn explain_held<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        viewer: &mut Viewer<'_>,
        snapshot: &Snapshot,
        accounts: &mut [HeldAccount],
        configure: bool,
    ) -> Result<()> {
        let mut explained = BTreeSet::new();
        for account in accounts.iter() {
            if let Some(person) = account.person {
                if viewer.sight(tx, person) == Sight::Inputs {
                    explained.insert(account.assignment);
                }
            }
        }
        // Claims of somebody hidden would show in the result.
        if explained.is_empty()
            || self.has_hidden_claims(tx, viewer.ident, &snapshot.assignments, |_, row| {
                viewer.people.get(&row.person) == Some(&Sight::Inputs)
            })?
        {
            return Ok(());
        }
        let unlinked: BTreeSet<_> = self
            .unlinked(&snapshot.health)
            .filter(|_| configure)
            .into_iter()
            .flatten()
            .map(|user| user.external_id)
            .collect();
        snapshot.evaluate_records(
            observation,
            |id| explained.contains(id),
            |mut results| {
                for account in accounts {
                    let id = account.assignment;
                    if !explained.contains(&id) {
                        continue;
                    }
                    let mut reason = HeldReason {
                        failed_attempt: snapshot.assignments.get(&id).and_then(failed_attempt),
                        ..HeldReason::default()
                    };
                    if let Some(result) = results.remove(&id) {
                        reason.pending_reinstatement =
                            result.action == Action::PendingReinstatement;
                        reason.issues = result.issues;
                        // The provider isn't read here, and a request without a result already
                        // says why nothing proves whose the User is.
                        let unknown = reason.failed_attempt == Some(FailedAttempt::Unknown);
                        reason.issues.retain(|issue| match issue {
                            Issue::IncompleteProvider => false,
                            Issue::UnverifiedOwnership => !unknown,
                            _ => true,
                        });
                    }
                    if unlinked.contains(&id)
                        && !reason.issues.contains(&Issue::UnverifiedOwnership)
                    {
                        reason.issues.push(Issue::UnverifiedOwnership);
                    }
                    account.reason = Some(reason);
                }
            },
        );
        Ok(())
    }
}
