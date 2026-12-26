use super::*;

fn qualify<'a>(
    dest: &Destination<'a>,
    person: &'a EntrySealedCommitted,
    id: Uuid,
    config: &RuleConfig,
    now: Duration,
) -> Result<bool> {
    let sources: Vec<_> = config.sources.iter().copied().collect();
    let rule = Rule::from_config(id, config, &sources, AliasRestrictions::default());
    let results = dest.evaluate(now, [(Person::Committed(person), &rule)]);
    match results.values().next().map(|row| &row.eligibility) {
        Some(Eligibility::Assigned) => Ok(true),
        Some(Eligibility::ConfirmedRemoval) => Ok(false),
        _ => Err(OperationError::InvalidState),
    }
}

fn routing_changed(old: &RuleConfig, next: &RuleConfig) -> bool {
    old.primary != next.primary || old.aliases != next.aliases
}

fn display_changed(old: &RuleConfig, next: &RuleConfig) -> bool {
    old.display_name != next.display_name
        || old.display_mapping != next.display_mapping
        || old.display_ownership != next.display_ownership
}

impl Target {
    fn validate_rule<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        ident: &Identity,
        id: Uuid,
        next: &RuleConfig,
        policy: &Policy,
        published: &mapping::Published,
    ) -> Result<()> {
        require(self.can(ASSIGN) || self.can(RULES))?;
        let previous = self.config.rules.get(&id);
        if previous.is_some_and(|old| old.retired || old == next)
            || (next.retired && previous.is_none())
            || id.is_nil()
        {
            return Err(OperationError::InvalidState);
        }
        let empty = BTreeSet::new();
        let old_sources = previous.map_or(&empty, |r| &r.sources);
        let routing = previous.is_none_or(|old| routing_changed(old, next));
        let display = previous.is_none_or(|old| display_changed(old, next));
        if routing || display || next.retired {
            require(self.can(RULES))?;
        }
        if routing {
            require(self.can(ROUTING))?;
        }
        if display {
            require(self.can(DISPLAY))?;
        }
        mapping::validate(next, policy).map_err(|_| OperationError::InvalidValueState)?;
        // Revocation must still allow retirement of a stale mapping.
        if !next.retired || routing || display {
            mapping::check_published(next, published)?;
            require(self.permissions.allows_rule(next))?;
        }
        // An alias can independently delegate mail delivery. Recheck both
        // sides of each changed mapping, even for a retained source UUID.
        for config in previous.into_iter().chain([next]) {
            for (alias_id, alias) in &config.aliases {
                let changed =
                    previous.and_then(|p| p.aliases.get(alias_id)) != next.aliases.get(alias_id);
                for source in alias.sources.iter().flatten() {
                    let access = source_access(tx, ident, *source)?;
                    if changed {
                        match source {
                            Source::Person(_) => {
                                require(self.can(ASSIGN) && permits(&access, &ASSIGN.into()))?
                            }
                            Source::Group(_) => {
                                require(self.can(GROUP) && permits(&access, &GROUP.into()))?
                            }
                        }
                    }
                }
            }
        }
        // A direct assignment delegate may preserve a template and group list,
        // never alter them. Both additions and removals check the source target.
        for source in old_sources.union(&next.sources) {
            let access = source_access(tx, ident, *source)?;
            if old_sources.contains(source) == next.sources.contains(source) {
                continue;
            }
            match source {
                Source::Person(_) => require(self.can(ASSIGN) && permits(&access, &ASSIGN.into()))?,
                Source::Group(_) => {
                    require(self.can(RULES) && self.can(GROUP) && permits(&access, &GROUP.into()))?
                }
            }
        }
        Ok(())
    }

    pub(super) fn review<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        ident: &Identity,
        proposal: Proposal,
        now: Duration,
    ) -> Result<Review> {
        require(ident.access_scope() == AccessScope::ReadWrite && self.visible(RULES))?;
        self.revision(proposal.revision)?;
        if proposal.loss_threshold.is_some() {
            require(self.can(CONFIGURE))?;
        } else if proposal.rules.is_empty() {
            return Err(OperationError::EmptyRequest);
        }
        let domains = self.domains();
        let dest = Destination {
            id: self.config.id,
            policy: self.policy(&domains),
            claims: None,
            observations: BTreeMap::new(),
        };
        let published = mapping::published(tx);
        for (id, next) in &proposal.rules {
            self.validate_rule(tx, ident, *id, next, &dest.policy, &published)?;
        }

        let mut losses = BTreeSet::new();
        // Never use a filtered person list for impact. Provider suspension does
        // not end a directory assignment, and additions cannot offset losses.
        if !proposal.rules.is_empty() {
            let people =
                tx.internal_search(filter!(f_eq(Attribute::Class, EntryClass::Person.into())))?;
            for person in people {
                for (id, next) in &proposal.rules {
                    let previous = self.config.rules.get(id);
                    let before = previous
                        .map(|old| qualify(&dest, &person, *id, old, now))
                        .transpose()?
                        .unwrap_or(false);
                    let after = qualify(&dest, &person, *id, next, now)?;
                    let mapping_changed = previous
                        .is_none_or(|old| routing_changed(old, next) || display_changed(old, next));
                    if before == after && !(after && mapping_changed) {
                        continue;
                    }
                    let access = effective(tx, ident, &person)?.search;
                    require(scope_visible(&access))?;
                    if after {
                        require(mapping_visible(&access, next))?;
                        let restricted = alias_restrictions(tx, &person, &published);
                        require(mapping::extensions_permitted(&next.primary, |attr| {
                            restricted.routable(attr)
                        }))?;
                        for alias in next.aliases.values() {
                            if alias.sources.as_ref().is_none_or(|sources| {
                                sources.iter().any(|s| mapping::matches(&person, s))
                            }) {
                                require(restricted.permits(&alias.value))?;
                            }
                        }
                    } else {
                        losses.insert(Loss {
                            assignment: assignment_id(self.config.id, person.get_uuid(), *id),
                            person: person.get_uuid(),
                            rule: *id,
                        });
                    }
                }
            }
        }
        Ok(Review {
            actor: ident.get_uuid(),
            destination: self.config.id,
            proposal,
            losses,
            previous_threshold: self.config.loss_threshold,
        })
    }
}

pub(super) fn scope_visible(access: &Access) -> bool {
    [
        Attribute::Class,
        Attribute::Uuid,
        Attribute::MemberOf,
        Attribute::AccountExpire,
        Attribute::AccountValidFrom,
    ]
    .iter()
    .all(|attr| permits(access, attr))
}

pub(super) fn readable(access: &Access, mapping: &Mapping) -> bool {
    mapping::render(mapping.into(), |attr| {
        permits(access, &attr)
            .then_some("sample")
            .ok_or(super::super::Issue::InvalidMapping)
    })
    .is_ok()
}

pub(super) fn routing_visible(access: &Access, rule: &RuleConfig) -> bool {
    readable(access, &rule.primary)
        && rule
            .aliases
            .values()
            .all(|alias| readable(access, &alias.value))
}

pub(super) fn display_visible(access: &Access, rule: &RuleConfig) -> bool {
    !rule.display_name
        || rule.display_mapping.as_ref().map_or_else(
            || permits(access, &Attribute::DisplayName),
            |display| readable(access, display),
        )
}

pub(super) fn mapping_visible(access: &Access, rule: &RuleConfig) -> bool {
    routing_visible(access, rule) && display_visible(access, rule)
}
