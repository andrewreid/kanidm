use crate::{ClientError, KanidmClient};
use kanidm_proto::constants::ATTR_DOMAIN_SCHEMA_MANIFEST;
use kanidm_proto::scim_v1::{
    client::{ScimListSchemaAttribute, ScimListSchemaClass},
    ScimEntryGetQuery,
};

impl KanidmClient {
    pub async fn idm_domain_apply_schema_manifest(
        &self,
        manifest: &str,
    ) -> Result<(), ClientError> {
        self.perform_put_request(
            &format!("/v1/domain/_attr/{ATTR_DOMAIN_SCHEMA_MANIFEST}"),
            [manifest],
        )
        .await
    }

    pub async fn idm_domain_get_schema_manifest(&self) -> Result<Option<String>, ClientError> {
        let values: Option<Vec<String>> = self
            .perform_get_request(&format!("/v1/domain/_attr/{ATTR_DOMAIN_SCHEMA_MANIFEST}"))
            .await?;
        Ok(values.and_then(|values| values.into_iter().next()))
    }

    pub async fn scim_schema_class_list(
        &self,
        query: Option<ScimEntryGetQuery>,
    ) -> Result<ScimListSchemaClass, ClientError> {
        self.perform_get_request_query("/scim/v1/Class", query)
            .await
    }

    pub async fn scim_schema_attribute_list(
        &self,
        query: Option<ScimEntryGetQuery>,
    ) -> Result<ScimListSchemaAttribute, ClientError> {
        self.perform_get_request_query("/scim/v1/Attribute", query)
            .await
    }
}
