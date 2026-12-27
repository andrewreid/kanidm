use super::{QueryServerReadV1, QueryServerWriteV1};
use kanidmd_lib::{
    idm::oauth2::{AuthoriseStep, AuthoriseTransaction},
    prelude::*,
};

impl QueryServerReadV1 {
    #[instrument(level = "info", skip_all, fields(uuid = ?eventid))]
    pub async fn handle_oauth2_transaction_begin(
        &self,
        client_auth_info: ClientAuthInfo,
        transaction: AuthoriseTransaction,
        eventid: Uuid,
    ) -> Result<(AuthoriseTransaction, AuthoriseStep), OperationError> {
        let ct = duration_from_epoch_now();
        let mut tx = self.idms.proxy_read().await?;
        let step = tx.check_oauth2_transaction(client_auth_info, &transaction, ct)?;
        let transaction = tx.normalise_oauth2_transaction_capture(transaction, ct)?;
        Ok((transaction, step))
    }

    #[instrument(
        level = "info",
        skip_all,
        fields(uuid = ?eventid)
    )]
    pub async fn handle_oauth2_transaction(
        &self,
        client_auth_info: ClientAuthInfo,
        transaction: &AuthoriseTransaction,
        eventid: Uuid,
    ) -> Result<AuthoriseStep, OperationError> {
        let ct = duration_from_epoch_now();
        let mut idms_prox_read = self.idms.proxy_read().await?;
        idms_prox_read.check_oauth2_transaction(client_auth_info, transaction, ct)
    }

    #[instrument(
        level = "info",
        skip_all,
        fields(uuid = ?eventid)
    )]
    pub async fn handle_oauth2_transaction_reject(
        &self,
        client_auth_info: ClientAuthInfo,
        transaction: &AuthoriseTransaction,
        consent_token: &str,
        eventid: Uuid,
    ) -> Result<AuthoriseStep, OperationError> {
        let ct = duration_from_epoch_now();
        let mut idms_prox_read = self.idms.proxy_read().await?;
        idms_prox_read.check_oauth2_transaction_reject(
            client_auth_info,
            transaction,
            consent_token,
            ct,
        )
    }
}

impl QueryServerWriteV1 {
    #[instrument(
        level = "info",
        skip_all,
        fields(uuid = ?eventid)
    )]
    pub async fn handle_oauth2_transaction_permit(
        &self,
        client_auth_info: ClientAuthInfo,
        transaction: &AuthoriseTransaction,
        consent_token: &str,
        eventid: Uuid,
    ) -> Result<AuthoriseStep, OperationError> {
        let ct = duration_from_epoch_now();
        let mut idms_prox_write = self.idms.proxy_write(ct).await?;
        idms_prox_write
            .check_oauth2_transaction_permit(client_auth_info, transaction, consent_token, ct)
            .and_then(|step| idms_prox_write.commit().map(|()| step))
    }
}
