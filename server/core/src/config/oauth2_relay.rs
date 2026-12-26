//! Explicit, bounded startup configuration for the narrow public OAuth relay.
use crypto_glue::{
    traits::EncodeDer,
    x509::{oiddb::rfc5280, x509b64, BasicConstraints, Certificate, ExtendedKeyUsage, KeyUsage},
};
use serde::Deserialize;
use std::{collections::BTreeSet, time::SystemTime};
use url::{Host, Url};

use crate::repl::config::{RepNodeConfig, ReplicationConfiguration};

pub const MAX_OAUTH2_RELAY_PEERS: usize = 32;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Oauth2RelayConfig {
    #[serde(default)]
    pub peers: Vec<Oauth2RelayPeer>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Oauth2RelayPeer {
    pub endpoint: Url,
    #[serde(with = "x509b64")]
    pub peer_cert: Certificate,
}

impl std::fmt::Debug for Oauth2RelayPeer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Oauth2RelayPeer")
            .field("endpoint", &self.endpoint)
            .finish_non_exhaustive()
    }
}

/// Validated after all file, environment and CLI configuration merges. This is
/// a startup snapshot; SIGHUP does not read configuration files again.
#[derive(Clone, Debug)]
pub struct ValidatedOauth2RelayConfig {
    peers: Vec<Oauth2RelayPeer>,
}

impl ValidatedOauth2RelayConfig {
    pub fn peers(&self) -> &[Oauth2RelayPeer] {
        &self.peers
    }
}

/// `repl` is not a URL-special scheme. Parse the host separately to apply IDNA,
/// lowercase and IP recognition, then use exactly this form for all comparisons.
pub fn canonical_relay_endpoint(endpoint: &Url) -> Result<Url, &'static str> {
    if endpoint.scheme() != "repl"
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.query().is_some()
        || endpoint.fragment().is_some()
        || !matches!(endpoint.path(), "" | "/")
    {
        return Err(
            "relay endpoint must be repl://DNS:port without credentials, query, fragment or path",
        );
    }
    let port = endpoint
        .port()
        .filter(|port| *port != 0)
        .ok_or("relay endpoint requires an explicit nonzero port")?;
    let hostname = endpoint
        .host_str()
        .ok_or("relay endpoint requires a DNS hostname")?;
    let Host::Domain(hostname) =
        Host::parse(hostname).map_err(|_| "relay endpoint has an invalid DNS hostname")?
    else {
        return Err("relay endpoint must use DNS, not an IP address");
    };
    let hostname = hostname.strip_suffix('.').unwrap_or(&hostname);
    // Host::parse accepts some names which are unsuitable for DNS/TLS.
    if hostname.is_empty()
        || hostname.len() > 253
        || hostname.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
    {
        return Err("relay endpoint has an invalid DNS hostname");
    }
    Url::parse(&format!("repl://{hostname}:{port}"))
        .map_err(|_| "relay endpoint has an invalid DNS hostname")
}

fn validate_certificate(cert: &Certificate) -> Result<(), &'static str> {
    let tbs = cert.tbs_certificate();
    if tbs
        .get_extension::<BasicConstraints>()
        .map_err(|_| "relay certificate has malformed basic constraints")?
        .is_some_and(|(_, constraints)| constraints.ca)
    {
        return Err("relay peer certificate must be a leaf");
    }
    if tbs
        .get_extension::<KeyUsage>()
        .map_err(|_| "relay certificate has malformed key usage")?
        .is_some_and(|(_, usage)| !usage.digital_signature())
    {
        return Err("relay certificate does not permit TLS signatures");
    }
    if tbs
        .get_extension::<ExtendedKeyUsage>()
        .map_err(|_| "relay certificate has malformed extended key usage")?
        .is_some_and(|(_, usage)| {
            !usage.0.contains(&rfc5280::ID_KP_SERVER_AUTH)
                || !usage.0.contains(&rfc5280::ID_KP_CLIENT_AUTH)
        })
    {
        return Err("relay certificate must permit both TLS server and client authentication");
    }
    Ok(())
}

impl Oauth2RelayConfig {
    pub fn validate(
        self,
        replication: Option<&ReplicationConfiguration>,
    ) -> Result<Option<ValidatedOauth2RelayConfig>, &'static str> {
        if self.peers.is_empty() {
            return Ok(None);
        }
        if self.peers.len() > MAX_OAUTH2_RELAY_PEERS {
            return Err("oauth2_relay exceeds 32 peers");
        }
        let replication =
            replication.ok_or("nonempty oauth2_relay requires replication transport")?;
        let local_endpoint = canonical_relay_endpoint(&replication.origin).map_err(|_| {
            "invalid replication.origin for oauth2_relay: expected repl://DNS:nonzero-port with no credentials, query, fragment or meaningful path"
        })?;
        let mut endpoints = BTreeSet::new();
        let mut leaves = BTreeSet::new();
        let mut peers = self.peers;
        for peer in &mut peers {
            peer.endpoint = canonical_relay_endpoint(&peer.endpoint)?;
            if peer.endpoint == local_endpoint {
                return Err("oauth2_relay contains the local replication endpoint");
            }
            if !endpoints.insert(peer.endpoint.clone()) {
                return Err("oauth2_relay contains a duplicate canonical endpoint");
            }
            let leaf = peer
                .peer_cert
                .to_der()
                .map_err(|_| "relay certificate is malformed")?;
            if !leaves.insert(leaf) {
                return Err("oauth2_relay contains a duplicate exact leaf certificate");
            }
            validate_certificate(&peer.peer_cert)?;
            let validity = peer.peer_cert.tbs_certificate().validity();
            let now = SystemTime::now();
            if now < validity.not_before.to_system_time()
                || now > validity.not_after.to_system_time()
            {
                eprintln!("WARNING: oauth2_relay peer {} certificate is outside its validity period; TLS will reject that peer", peer.endpoint);
            }
            for (endpoint, node) in &replication.manual {
                if canonical_relay_endpoint(endpoint).ok().as_ref() != Some(&peer.endpoint) {
                    continue;
                }
                let cert = match node {
                    RepNodeConfig::AllowPull { consumer_cert } => consumer_cert,
                    RepNodeConfig::Pull { supplier_cert, .. } => supplier_cert,
                    RepNodeConfig::MutualPull { partner_cert, .. } => partner_cert,
                };
                if cert != &peer.peer_cert {
                    eprintln!("WARNING: oauth2_relay and replication have different certificate pins for {}; their permissions remain independent", peer.endpoint);
                }
            }
        }
        Ok(Some(ValidatedOauth2RelayConfig { peers }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_endpoint_normalises_non_special_hosts() {
        for value in [
            "repl://EXAMPLE.com:8444",
            "repl://example.com.:8444/",
            "repl://%65xample.com:8444",
            "repl://example.com。:8444/",
        ] {
            assert_eq!(
                canonical_relay_endpoint(&value.parse().unwrap())
                    .unwrap()
                    .as_str(),
                "repl://example.com:8444"
            );
        }
        assert_eq!(
            canonical_relay_endpoint(&"repl://BÜCHER.example:8444/".parse().unwrap())
                .unwrap()
                .as_str(),
            "repl://xn--bcher-kva.example:8444"
        );
    }

    #[test]
    fn canonical_endpoint_rejects_non_dns_or_non_transport_urls() {
        for value in [
            "https://example.com:8444",
            "repl://example.com",
            "repl://example.com:0",
            "repl://user@example.com:8444",
            "repl://user:password@example.com:8444",
            "repl://example.com:8444/metadata",
            "repl://example.com:8444?query",
            "repl://example.com:8444#fragment",
            "repl://127.0.0.1:8444",
            "repl://127.1:8444",
            "repl://0x7f000001:8444",
            "repl://[::1]:8444",
            "repl://example.com..:8444",
            "repl://bad_name.example:8444",
            "repl://-example.com:8444",
        ] {
            let parsed: Url = value.parse().unwrap();
            assert!(canonical_relay_endpoint(&parsed).is_err(), "{value}");
        }
    }
}
