//! Generates the test CA. This is separate because the writer's tests in `kanidmd_lib` use the same
//! fixture, but can't depend on `kanidmd_core`.

use super::tls::TestCa;
use kanidmd_core::config::{Configuration, TlsConfiguration};

impl TestCa {
    pub fn generate() -> Self {
        let dir = tempfile::tempdir().expect("Failed to create directory");
        let mut config = Configuration::new_for_test();
        config.origin = "https://localhost".parse().expect("Invalid origin");
        config.tls_config = Some(TlsConfiguration {
            chain: dir.path().join("chain.pem"),
            key: dir.path().join("key.pem"),
            client_ca: None,
        });
        kanidmd_core::cert_generate_core(&config);
        TestCa { dir }
    }
}
