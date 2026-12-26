//! Actual daemon startup validation must reject explicit relay peers before DB initialization.
use std::{fs, path::Path, process::Command};

fn cli(path: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_kanidmd"));
    command
        .env_clear()
        .current_dir(path)
        .args(["--config-path", "server.toml"]);
    command
}

#[test]
fn configtest_rejects_invalid_relay_peer_before_initializing_database() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    let base = r#"
        version = "2"
        domain = "idm.example.com"
        origin = "https://idm.example.com"
        bindaddress = "127.0.0.1:0"
        adminbindpath = "admin.sock"
        db_path = "./kanidm.db"
        tls_chain = "./chain.pem"
        tls_key = "./key.pem"
        thread_count = 1
    "#;
    fs::write(path.join("server.toml"), base).unwrap();
    assert!(cli(path)
        .arg("cert-generate")
        .output()
        .unwrap()
        .status
        .success());
    assert!(!path.join("kanidm.db").exists());
    // Reuse the daemon's generated public HTTPS leaf. Invalid endpoint validation
    // precedes key-usage validation; a valid encoding gets through TOML parsing.
    let chain = fs::read_to_string(path.join("chain.pem")).unwrap();
    let certificate = chain
        .split("-----BEGIN CERTIFICATE-----")
        .nth(1)
        .unwrap()
        .split("-----END CERTIFICATE-----")
        .next()
        .unwrap()
        .split_whitespace()
        .collect::<String>()
        .replace('+', "-")
        .replace('/', "_")
        .trim_end_matches('=')
        .to_owned();
    fs::write(
        path.join("server.toml"),
        format!(
            r#"{base}
        [replication]
        origin = "repl://localhost:8444"
        bindaddress = "127.0.0.1:0"
        [[oauth2_relay.peers]]
        endpoint = "repl://127.0.0.1:8444"
        peer_cert = "{certificate}"
    "#
        ),
    )
    .unwrap();
    let output = cli(path).arg("configtest").output().unwrap();
    assert!(!output.status.success());
    let messages = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        messages.contains("Invalid oauth2_relay configuration"),
        "{messages}"
    );
    assert!(
        messages.contains("relay endpoint must use DNS"),
        "{messages}"
    );
    for name in ["kanidm.db", "kanidm.db-wal", "kanidm.db-shm"] {
        assert!(
            !path.join(name).exists(),
            "invalid relay config initialized {name}"
        );
    }
}
