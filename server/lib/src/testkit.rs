use std::str::FromStr;

use crate::{
    be::{Backend, BackendConfig},
    prelude::*,
    schema::Schema,
};

#[derive(Clone, Copy)]
pub struct TestConfiguration {
    pub domain_level: DomainVersion,
    #[cfg(any(test, feature = "test"))]
    pub oauth2_dcr_test_fixture: bool,
    // This is literally here to make clippy happy, just leave it alone!
    // if you don't believe me then remove it and run 'cargo clippy --all-targets' it'll complain
    // about "struct update has no effect, all the fields in the struct have already been specified"
    // because the domain_level was set, then we ..Default::default() the "rest"
    #[allow(dead_code)]
    pub ignore_this_field: bool,
}

impl Default for TestConfiguration {
    fn default() -> Self {
        TestConfiguration {
            domain_level: DOMAIN_TGT_LEVEL,
            #[cfg(any(test, feature = "test"))]
            oauth2_dcr_test_fixture: false,
            ignore_this_field: false,
        }
    }
}

#[allow(clippy::expect_used)]
pub async fn setup_test(config: TestConfiguration) -> QueryServer {
    sketching::test_init();

    // Create an in memory BE
    let schema_outer = Schema::new().expect("Failed to init schema");
    let idxmeta = {
        let schema_txn = schema_outer.write();
        schema_txn.reload_idxmeta()
    };
    let be =
        Backend::new(BackendConfig::new_test("main"), idxmeta, false).expect("Failed to init BE");

    let test_server = query_server(config, be, schema_outer).expect("Failed to setup Query Server");

    test_server
        .initialise_helper(duration_from_epoch_now(), config.domain_level)
        .await
        .expect("init failed!");

    test_server
}

#[allow(clippy::expect_used)]
pub async fn setup_pair_test(config: TestConfiguration) -> (QueryServer, QueryServer) {
    sketching::test_init();

    let qs_a = {
        // Create an in memory BE
        let schema_outer = Schema::new().expect("Failed to init schema");
        let idxmeta = {
            let schema_txn = schema_outer.write();
            schema_txn.reload_idxmeta()
        };
        let be = Backend::new(BackendConfig::new_test("db_a"), idxmeta, false)
            .expect("Failed to init BE");

        // Init is called via the proc macro
        query_server(config, be, schema_outer).expect("Failed to setup Query Server")
    };

    let qs_b = {
        // Create an in memory BE
        let schema_outer = Schema::new().expect("Failed to init schema");
        let idxmeta = {
            let schema_txn = schema_outer.write();
            schema_txn.reload_idxmeta()
        };
        let be = Backend::new(BackendConfig::new_test("db_b"), idxmeta, false)
            .expect("Failed to init BE");

        // Init is called via the proc macro
        query_server(config, be, schema_outer).expect("Failed to setup Query Server")
    };

    qs_a.initialise_helper(duration_from_epoch_now(), config.domain_level)
        .await
        .expect("init failed!");

    qs_b.initialise_helper(duration_from_epoch_now(), config.domain_level)
        .await
        .expect("init failed!");

    (qs_a, qs_b)
}

#[allow(clippy::expect_used)]
pub async fn setup_idm_test(
    config: TestConfiguration,
) -> (IdmServer, IdmServerDelayed, IdmServerAudit) {
    let qs = setup_test(config).await;

    IdmServer::new(
        qs,
        &Url::from_str("https://idm.example.com").expect("Failed to parse URL"),
        true,
        duration_from_epoch_now(),
    )
    .await
    .expect("Failed to setup idms")
}

fn query_server(
    config: TestConfiguration,
    be: Backend,
    schema: Schema,
) -> Result<QueryServer, OperationError> {
    #[cfg(any(test, feature = "test"))]
    if config.oauth2_dcr_test_fixture {
        return QueryServer::new_oauth2_dcr_test_fixture(
            be,
            schema,
            "example.com".to_string(),
            Duration::ZERO,
        );
    }
    let _ = config;
    QueryServer::new(be, schema, "example.com".to_string(), Duration::ZERO)
}
