use super::{SchemaAttribute, SchemaTransaction, SchemaWriteTransaction};
use crate::prelude::*;
use crypto_glue::{s256::Sha256, traits::Digest};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use url::Url;

pub(crate) const DOMAIN_SCHEMA_MANIFEST_LEVEL: DomainVersion = DOMAIN_LEVEL_1_13;
const MAX_MANIFEST_BYTES: usize = 16 * 1024;
const MAX_PERSON_ATTRIBUTES: usize = 64;
const ATTRIBUTE_PREFIX: &str = "ext_";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct DomainSchemaManifest {
    hash: String,
    document: ManifestDocument,
}

// The versioned hash input is compact JSON of this struct, in declaration order.
// Person attributes are sorted by canonical name before the publisher hashes it.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManifestDocument {
    format_version: u32,
    revision: u32,
    publisher: Url,
    person_attributes: Vec<PersonAttribute>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct PersonAttribute {
    name: String,
    syntax: ManifestSyntax,
    uuid: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum ManifestSyntax {
    String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManifestEdit {
    format_version: u32,
    revision: u32,
    expected_hash: Option<String>,
    person_attributes: Vec<AttributeDeclaration>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct AttributeDeclaration {
    name: String,
    syntax: ManifestSyntax,
}

impl DomainSchemaManifest {
    pub(crate) fn normalise_edit(json: &str) -> Result<String, OperationError> {
        let edit: ManifestEdit = Self::decode(json)?;
        serde_json::to_string(&edit).map_err(Self::invalid)
    }

    pub(crate) fn parse(json: &str) -> Result<Self, OperationError> {
        let manifest: Self = Self::decode(json)?;
        manifest.validate()?;
        Ok(manifest)
    }

    fn decode<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, OperationError> {
        if json.len() > MAX_MANIFEST_BYTES {
            return Err(Self::invalid("document exceeds 16 KiB"));
        }
        serde_json::from_str(json).map_err(|err| Self::invalid(format!("invalid document: {err}")))
    }

    fn validate_header(
        format_version: u32,
        revision: u32,
        field_count: usize,
    ) -> Result<(), OperationError> {
        if format_version != 1 || revision == 0 {
            return Err(Self::invalid(
                "expected format version 1 and a positive revision",
            ));
        }
        if !(1..=MAX_PERSON_ATTRIBUTES).contains(&field_count) {
            return Err(Self::invalid("expected between 1 and 64 person attributes"));
        }
        Ok(())
    }

    pub(crate) fn valid_name(name: &str) -> bool {
        name.len() <= 64
            && name.strip_prefix(ATTRIBUTE_PREFIX).is_some_and(|suffix| {
                suffix
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_lowercase)
                    && suffix
                        .bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
            })
    }

    pub(crate) fn is_extension(attr: &Attribute) -> bool {
        attr.as_str().starts_with(ATTRIBUTE_PREFIX)
    }

    fn document_hash(document: &ManifestDocument) -> Result<String, OperationError> {
        let canonical = serde_json::to_vec(document).map_err(Self::invalid)?;
        Ok(hex::encode(Sha256::digest(canonical)))
    }

    pub(crate) fn publish(
        json: &str,
        publisher: &Url,
        previous: Option<&Self>,
    ) -> Result<Self, OperationError> {
        let mut edit: ManifestEdit = Self::decode(json)?;
        Self::validate_header(
            edit.format_version,
            edit.revision,
            edit.person_attributes.len(),
        )?;
        for field in &mut edit.person_attributes {
            field.name.make_ascii_lowercase();
            if !Self::valid_name(&field.name) {
                return Err(Self::invalid(
                    "use an ext_ name with a letter followed by letters, numbers or underscores",
                ));
            }
        }
        edit.person_attributes
            .sort_unstable_by(|a, b| a.name.cmp(&b.name));
        if !edit
            .person_attributes
            .iter()
            .is_sorted_by(|previous, next| previous.name < next.name)
        {
            return Err(Self::invalid("duplicate attribute name"));
        }

        let existing_fields = previous
            .map(|manifest| manifest.document.person_attributes.as_slice())
            .unwrap_or_default();
        if let Some(previous) = previous {
            previous.validate_publisher(Some(publisher))?;
            let same_fields = edit.person_attributes.len() == existing_fields.len()
                && edit
                    .person_attributes
                    .iter()
                    .zip(existing_fields)
                    .all(|(edit, active)| edit.name == active.name && edit.syntax == active.syntax);
            if edit.revision == previous.revision() && same_fields {
                return Ok(previous.clone());
            }
        }
        if edit.expected_hash.as_deref() != previous.map(Self::hash) {
            return Err(Self::invalid(
                "expectedHash does not match the active manifest",
            ));
        }
        if previous.map_or(Some(1), |manifest| manifest.revision().checked_add(1))
            != Some(edit.revision)
        {
            return Err(Self::invalid(
                "the revision must be one above the active revision",
            ));
        }

        let person_attributes = edit
            .person_attributes
            .into_iter()
            .map(|field| {
                let uuid = existing_fields
                    .iter()
                    .find(|active| active.name == field.name)
                    .map_or_else(Uuid::new_v4, |active| active.uuid);
                PersonAttribute {
                    name: field.name,
                    syntax: field.syntax,
                    uuid,
                }
            })
            .collect();
        let document = ManifestDocument {
            format_version: edit.format_version,
            revision: edit.revision,
            publisher: publisher.clone(),
            person_attributes,
        };
        let published = Self {
            hash: Self::document_hash(&document)?,
            document,
        };
        published.validate()?;
        if previous.is_some_and(|manifest| !published.covers(manifest)) {
            return Err(Self::invalid(
                "schema edits must preserve existing field definitions",
            ));
        }
        Ok(published)
    }

    pub(crate) fn validate(&self) -> Result<(), OperationError> {
        let document = &self.document;
        Self::validate_header(
            document.format_version,
            document.revision,
            document.person_attributes.len(),
        )?;
        let mut uuids = BTreeSet::new();
        for field in &document.person_attributes {
            if !Self::valid_name(&field.name)
                || field.uuid < DYNAMIC_RANGE_MINIMUM_UUID
                || !uuids.insert(field.uuid)
            {
                return Err(Self::invalid(
                    "invalid name or invalid or duplicate field UUID",
                ));
            }
        }
        if !document
            .person_attributes
            .iter()
            .is_sorted_by(|previous, next| previous.name < next.name)
        {
            return Err(Self::invalid(
                "fields must have distinct names in canonical order",
            ));
        }
        if self.hash != Self::document_hash(document)? {
            return Err(Self::invalid(
                "canonical manifest hash does not match the document",
            ));
        }
        Ok(())
    }

    pub(crate) fn validate_publisher(&self, expected: Option<&Url>) -> Result<(), OperationError> {
        if expected != Some(&self.document.publisher) {
            return Err(Self::invalid(
                "manifest publisher differs from schema_manifest_publisher",
            ));
        }
        Ok(())
    }

    pub(crate) fn revision(&self) -> u32 {
        self.document.revision
    }

    pub(crate) fn hash(&self) -> &str {
        &self.hash
    }

    pub(crate) fn to_json(&self) -> Result<String, OperationError> {
        serde_json::to_string(self).map_err(Self::invalid)
    }

    pub(crate) fn covers(&self, other: &Self) -> bool {
        self.document.publisher == other.document.publisher
            && self.revision() >= other.revision()
            && other
                .document
                .person_attributes
                .iter()
                .all(|attr| self.document.person_attributes.contains(attr))
    }

    /// Return only published string fields installed under the same identity in
    /// this transaction's person schema. A name alone is insufficient.
    pub(crate) fn person_strings(&self, schema: &impl SchemaTransaction) -> BTreeSet<Attribute> {
        let Some(person) = schema.get_classes().get(EntryClass::Person.as_str()) else {
            return BTreeSet::new();
        };
        self.document
            .person_attributes
            .iter()
            .filter_map(|field| {
                let attr = Attribute::from(field.name.as_str());
                let active = schema.get_attributes().get(&attr)?;
                (matches!(field.syntax, ManifestSyntax::String)
                    && matches!(attr, Attribute::Custom(_))
                    && active.uuid == field.uuid
                    && active.syntax == SyntaxType::Utf8String
                    && !active.multivalue
                    && !active.phantom
                    && person.may.contains(&attr))
                .then_some(attr)
            })
            .collect()
    }

    pub(crate) fn contains(&self, attr: &Attribute) -> bool {
        self.document
            .person_attributes
            .iter()
            .any(|field| field.name == attr.as_str())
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
        let mut attributes = Vec::with_capacity(self.document.person_attributes.len());
        for field in &self.document.person_attributes {
            let attr = Attribute::from(field.name.as_str());
            if !matches!(attr, Attribute::Custom(_)) || schema.get_attributes().contains_key(&attr)
            {
                return Err(Self::invalid(format!(
                    "attribute {} collides with the compiled schema",
                    field.name
                )));
            }
            person.may.push(attr.clone());
            attributes.push(SchemaAttribute {
                name: attr,
                uuid: field.uuid,
                description: field.name.clone(),
                syntax: match field.syntax {
                    ManifestSyntax::String => SyntaxType::Utf8String,
                },
                indexed: true,
                ..Default::default()
            });
        }
        // Optional, non-unique strings do not affect unique or reference caches.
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
