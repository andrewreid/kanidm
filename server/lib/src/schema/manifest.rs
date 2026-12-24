use super::{SchemaAttribute, SchemaTransaction, SchemaWriteTransaction};
use crate::prelude::*;
use serde::{Deserialize, Serialize};

pub(crate) const DOMAIN_SCHEMA_MANIFEST_LEVEL: DomainVersion = DOMAIN_LEVEL_1_13;
const MAX_MANIFEST_BYTES: usize = 16 * 1024;

/// The domain-owned extension to the compiled schema. Format 1 supports optional,
/// single-valued UTF-8 fields on persons.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DomainSchemaManifest {
    format_version: u32,
    revision: u32,
    person_attributes: Vec<PersonAttribute>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(deny_unknown_fields)]
struct PersonAttribute {
    name: String,
    uuid: Uuid,
}

impl DomainSchemaManifest {
    pub(crate) fn parse(json: &str) -> Result<Self, OperationError> {
        if json.len() > MAX_MANIFEST_BYTES {
            return Err(Self::invalid("document exceeds 16 KiB"));
        }

        let mut manifest: Self = serde_json::from_str(json)
            .map_err(|err| Self::invalid(format!("invalid document: {err}")))?;
        manifest.person_attributes.sort_unstable();
        manifest.validate()?;
        Ok(manifest)
    }

    pub(crate) fn validate(&self) -> Result<(), OperationError> {
        if self.format_version != 1 || self.revision == 0 {
            return Err(Self::invalid(
                "expected format version 1 and a positive revision",
            ));
        }
        if self.person_attributes.is_empty()
            || self.person_attributes.len() > 2
            || !self
                .person_attributes
                .windows(2)
                .all(|pair| pair[0] < pair[1])
        {
            return Err(Self::invalid("expected one or both distinct name fields"));
        }

        // The format fixes each field's identity so that two independent activations
        // can be combined without reinterpreting values already written on a replica.
        for PersonAttribute { name, uuid } in &self.person_attributes {
            let expected = match name.as_str() {
                "firstName" => uuid::uuid!("cc67a2d2-9795-4db0-b72e-09323925e224"),
                "lastName" => uuid::uuid!("7d506ec8-d22a-493b-ba7c-aa4a12ab9302"),
                _ => return Err(Self::invalid(format!("unsupported attribute {name}"))),
            };
            if *uuid != expected {
                return Err(Self::invalid(format!(
                    "unexpected attribute UUID for {name}"
                )));
            }
        }
        Ok(())
    }

    pub(crate) fn normalise_json(json: &str) -> Result<String, OperationError> {
        Self::parse(json)?.to_json()
    }

    pub(crate) fn to_json(&self) -> Result<String, OperationError> {
        serde_json::to_string(self).map_err(Self::invalid)
    }

    pub(crate) fn covers(&self, other: &Self) -> bool {
        self.revision >= other.revision
            && other
                .person_attributes
                .iter()
                .all(|attr| self.person_attributes.contains(attr))
    }

    pub(crate) fn contains(&self, attr: &Attribute) -> bool {
        self.person_attributes
            .iter()
            .any(|field| Attribute::from(field.name.as_str()) == *attr)
    }

    pub(crate) fn validate_edit(&self, previous: &Self) -> Result<(), OperationError> {
        if self != previous && (self.revision == previous.revision || !self.covers(previous)) {
            return Err(Self::invalid(
                "schema edits require a newer revision and must preserve existing fields",
            ));
        }
        Ok(())
    }

    /// Independent edits can share a revision. Replicas converge on the union of their
    /// fields and the highest revision. The revision alone does not identify the schema.
    pub(crate) fn merge(mut self, other: &Self) -> Self {
        self.revision = self.revision.max(other.revision);
        self.person_attributes
            .extend(other.person_attributes.iter().cloned());
        self.person_attributes.sort_unstable();
        self.person_attributes.dedup();
        self
    }

    pub(crate) fn invalid(reason: impl std::fmt::Display) -> OperationError {
        OperationError::SchemaViolation(SchemaError::InvalidAttributeSyntax(format!(
            "domain schema manifest: {reason}"
        )))
    }

    pub(crate) fn apply(
        &self,
        schema: &mut SchemaWriteTransaction<'_>,
    ) -> Result<(), OperationError> {
        let mut person = schema
            .get_classes()
            .get(EntryClass::Person.as_str())
            .cloned()
            .ok_or_else(|| Self::invalid("compiled schema is missing the person class"))?;
        let mut attributes = Vec::with_capacity(self.person_attributes.len());
        for PersonAttribute { name, uuid } in &self.person_attributes {
            let attr = Attribute::from(name.as_str());
            if schema.get_attributes().contains_key(&attr) {
                return Err(Self::invalid(format!(
                    "attribute {name} collides with the compiled schema"
                )));
            }
            person.may.push(attr.clone());
            attributes.push(SchemaAttribute {
                name: attr,
                uuid: *uuid,
                description: name.clone(),
                syntax: SyntaxType::Utf8String,
                indexed: true,
                ..Default::default()
            });
        }

        // These attributes are non-unique strings. They do not affect the
        // core caches for unique attributes and references.
        schema
            .attributes
            .extend(attributes.into_iter().map(|attr| (attr.name.clone(), attr)));
        schema.classes.insert(person.name.clone(), person);

        let errors = schema
            .validate()
            .into_iter()
            .filter_map(Result::err)
            .collect::<Vec<_>>();
        if errors.is_empty() {
            Ok(())
        } else {
            Err(Self::invalid(format!(
                "schema consistency checks failed: {errors:?}"
            )))
        }
    }
}
