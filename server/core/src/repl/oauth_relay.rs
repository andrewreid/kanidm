//! Narrow public OAuth token relay. This protocol never carries an identity or
//! authorisation result. Its separate ALPN selects small frames before decoding,
//! independently of the legacy replication batch codec.
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::io::{self, Write};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use uuid::Uuid;

pub(super) const ALPN: &[u8] = b"kanidm-oauth-relay/2";
pub(super) const VERSION: u16 = 2;
pub(super) const MAX_FRAME: usize = 64 * 1024;

/// Live routing evidence authenticated by the pinned TLS channel. Certificate
/// subjects are deliberately absent: refresh can change the running server ID.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ReceiverIdentity {
    pub domain: Uuid,
    pub server: Uuid,
    pub approval_process: Uuid,
    pub dpop_nonce: Option<String>,
}

// These types intentionally have no Debug implementation: every consuming
// frame and response may contain credentials, tokens or signed proofs.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) enum Request {
    Metadata {
        version: u16,
    },
    TokenOnce {
        receiver: ReceiverIdentity,
        public_request: Box<PublicRequest>,
        audit_event: Uuid,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) enum Response {
    Metadata {
        version: u16,
        receiver: ReceiverIdentity,
    },
    NotExecuted(NotExecuted),
    Executed(PublicResponse),
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(super) enum NotExecuted {
    UnsupportedVersion,
    TargetMismatch,
    Unavailable,
    UnsupportedRequest,
}

/// Only dynamic public code and refresh forms are representable. Client secrets
/// and all HTTP authentication headers are excluded from this wire contract.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PublicRequest {
    pub client_id: String,
    pub grant: PublicGrant,
    pub proof: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) enum PublicGrant {
    Code {
        code: String,
        redirect_uri: url::Url,
        code_verifier: Option<String>,
        resource: Vec<String>,
    },
    Refresh {
        refresh_token: String,
        scope: Option<std::collections::BTreeSet<String>>,
        resource: Vec<String>,
    },
}

use crate::https::oauth2::PublicTokenResponse as PublicResponse;

// Unlike the large replication codec, this allocates only after checking the
// length prefix. A capped encoder also refuses an oversized local payload.
pub(super) async fn read_frame<T: DeserializeOwned>(
    io: &mut (impl AsyncRead + Unpin),
) -> io::Result<T> {
    let length = io.read_u64().await?;
    if length == 0 || length > MAX_FRAME as u64 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "relay frame length",
        ));
    }
    let mut bytes = vec![0; length as usize];
    io.read_exact(&mut bytes).await?;
    serde_json::from_slice(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "relay frame encoding"))
}

struct LimitedBuffer(Vec<u8>);
impl Write for LimitedBuffer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_FRAME.saturating_sub(self.0.len()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "relay frame length",
            ));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) fn encode_frame<T: Serialize>(value: &T) -> io::Result<Vec<u8>> {
    let mut buffer = LimitedBuffer(Vec::new());
    serde_json::to_writer(&mut buffer, value)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "relay frame encoding"))?;
    Ok(buffer.0)
}

pub(super) async fn write_encoded_frame(
    io: &mut (impl AsyncWrite + Unpin),
    bytes: &[u8],
) -> io::Result<()> {
    io.write_u64(bytes.len() as u64).await?;
    io.write_all(bytes).await?;
    io.flush().await
}

pub(super) async fn write_frame<T: Serialize>(
    io: &mut (impl AsyncWrite + Unpin),
    value: &T,
) -> io::Result<()> {
    let bytes = encode_frame(value)?;
    write_encoded_frame(io, &bytes).await
}

use crate::config::ValidatedOauth2RelayConfig;
use crypto_glue::traits::EncodeDer;
use rustls::{
    pki_types::{CertificateDer, PrivateKeyDer, ServerName},
    ClientConfig, RootCertStore,
};
use std::{sync::Arc, time::Duration};
use tokio::{
    net::TcpStream,
    sync::{RwLock, Semaphore},
    time::timeout,
};
use tokio_rustls::{client::TlsStream, TlsConnector};

const DEADLINE: Duration = Duration::from_secs(10);
const MAX_PEERS: usize = crate::config::MAX_OAUTH2_RELAY_PEERS;
const MAX_CONCURRENT: usize = 16;
const MAX_PROBES: usize = 8;
const PROBE_DEADLINE: Duration = Duration::from_secs(1);

#[derive(Clone)]
struct RelayPeer {
    endpoint: url::Url,
    exact_leaf: CertificateDer<'static>,
    connector: TlsConnector,
}
pub(super) struct Configuration {
    peers: Vec<RelayPeer>,
}

impl Configuration {
    pub(super) fn receive_leaves(&self) -> Vec<CertificateDer<'static>> {
        self.peers
            .iter()
            .map(|peer| peer.exact_leaf.clone())
            .collect()
    }
}

/// Owned by the ordinary write actor, populated by the existing replication
/// supervisor. Reload withdraws the generation before rebuilding TLS material.
/// The current supervisor reloads certificates from a startup config snapshot;
/// it does not reread the operator's config file.
pub(crate) struct RelayState {
    current: RwLock<Option<Arc<Configuration>>>,
    outbound: Semaphore,
    inbound: Semaphore,
    #[cfg(test)]
    consuming_attempts: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    executions: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    lose_response: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    stall_response: std::sync::atomic::AtomicBool,
}
impl Default for RelayState {
    fn default() -> Self {
        Self {
            current: RwLock::new(None),
            outbound: Semaphore::new(MAX_CONCURRENT),
            inbound: Semaphore::new(MAX_CONCURRENT),
            #[cfg(test)]
            consuming_attempts: std::sync::atomic::AtomicUsize::new(0),
            #[cfg(test)]
            executions: std::sync::atomic::AtomicUsize::new(0),
            #[cfg(test)]
            lose_response: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            stall_response: std::sync::atomic::AtomicBool::new(false),
        }
    }
}
impl RelayState {
    pub(super) async fn withdraw(&self) {
        *self.current.write().await = None;
    }

    /// Build a complete relay generation without granting any authority yet.
    /// The supervisor publishes it only after the listener's TLS acceptor is ready.
    pub(super) fn prepare(
        config: Option<&ValidatedOauth2RelayConfig>,
        key: &PrivateKeyDer<'static>,
        cert: &CertificateDer<'static>,
    ) -> Result<Option<Configuration>, ()> {
        let Some(config) = config else {
            return Ok(None);
        };
        let mut peers = Vec::new();
        for peer in config.peers() {
            if peers.len() == MAX_PEERS {
                tracing::error!("OAuth relay peer limit exceeded during runtime preparation");
                return Err(());
            }
            let exact_leaf = CertificateDer::from(peer.peer_cert.to_der().map_err(|err| {
                tracing::error!(?err, "Unable to encode OAuth relay peer certificate");
            })?);
            // Alternate endpoint aliases must not make this server its own peer.
            if exact_leaf == *cert {
                tracing::error!("OAuth relay peer certificate matches the local replication leaf; relay remains withdrawn");
                return Err(());
            }
            let mut roots = RootCertStore::empty();
            roots.add(exact_leaf.clone()).map_err(|err| {
                tracing::error!(
                    ?err,
                    "Unable to add OAuth relay destination certificate root"
                );
            })?;
            let mut tls = ClientConfig::builder_with_provider(
                rustls::crypto::aws_lc_rs::default_provider().into(),
            )
            .with_safe_default_protocol_versions()
            .and_then(|builder| {
                builder
                    .with_root_certificates(roots)
                    .with_client_auth_cert(vec![cert.clone()], key.clone_key())
            })
            .map_err(|err| {
                tracing::error!(?err, "Unable to configure OAuth relay TLS client");
            })?;
            tls.alpn_protocols = vec![ALPN.to_vec()];
            peers.push(RelayPeer {
                endpoint: peer.endpoint.clone(),
                exact_leaf,
                connector: TlsConnector::from(Arc::new(tls)),
            });
        }
        Ok((!peers.is_empty()).then_some(Configuration { peers }))
    }

    pub(super) async fn publish(&self, config: Option<Configuration>) {
        *self.current.write().await = config.map(Arc::new);
    }

    #[cfg(test)]
    async fn configure(
        &self,
        config: &crate::config::Oauth2RelayConfig,
        key: &PrivateKeyDer<'static>,
        cert: &CertificateDer<'static>,
    ) {
        self.withdraw().await;
        let config = config
            .clone()
            .validate(Some(&super::config::ReplicationConfiguration::default()))
            .unwrap();
        self.publish(Self::prepare(config.as_ref(), key, cert).unwrap())
            .await;
    }

    async fn authorised(
        &self,
        generation: &Arc<Configuration>,
        leaf: &CertificateDer<'static>,
    ) -> bool {
        self.current.read().await.as_ref().is_some_and(|current| {
            Arc::ptr_eq(current, generation)
                && current.peers.iter().any(|peer| peer.exact_leaf == *leaf)
        })
    }
}

async fn connect(peer: &RelayPeer) -> io::Result<TlsStream<TcpStream>> {
    let domain = peer
        .endpoint
        .domain()
        .ok_or_else(|| io::Error::other("relay endpoint"))?;
    let name =
        ServerName::try_from(domain.to_owned()).map_err(|_| io::Error::other("relay endpoint"))?;
    // DNS and connect are inside the operation deadline. Only operator-supplied
    // endpoints are resolved; metadata never supplies addresses.
    let port = peer.endpoint.port().unwrap_or(443);
    let tcp = TcpStream::connect((domain, port)).await?;
    let tls = peer.connector.connect(name, tcp).await?;
    let session = tls.get_ref().1;
    if session.alpn_protocol() != Some(ALPN)
        || session.peer_certificates().and_then(|chain| chain.first()) != Some(&peer.exact_leaf)
    {
        return Err(io::Error::other("relay peer pin or protocol"));
    }
    Ok(tls)
}

use kanidm_proto::oauth2::{AccessTokenRequest, ClientPostAuth, GrantTypeReq};
use kanidmd_lib::{
    idm::{
        authentication::ClientAuthInfo,
        oauth2::dynamic::relay::{RelayIdentity, RoutingTarget},
    },
    prelude::IdmServer,
    server::identity::Source,
};

impl From<RelayIdentity> for ReceiverIdentity {
    fn from(value: RelayIdentity) -> Self {
        Self {
            domain: value.domain,
            server: value.server,
            approval_process: value.approval_process,
            dpop_nonce: value.dpop_nonce,
        }
    }
}
impl From<ReceiverIdentity> for RelayIdentity {
    fn from(value: ReceiverIdentity) -> Self {
        Self {
            domain: value.domain,
            server: value.server,
            approval_process: value.approval_process,
            dpop_nonce: value.dpop_nonce,
        }
    }
}
impl PublicRequest {
    fn from_request(request: &AccessTokenRequest, proofs: &[Vec<u8>]) -> Option<Self> {
        if request.client_post_auth.client_secret.is_some() {
            return None;
        }
        let [proof] = proofs else { return None };
        let client_id = request.client_post_auth.client_id.clone()?;
        if !kanidmd_lib::idm::oauth2::dynamic::is_dynamic(&client_id) {
            return None;
        }
        let grant = match &request.grant_type {
            GrantTypeReq::AuthorizationCode {
                code,
                redirect_uri,
                code_verifier,
                resource,
            } => PublicGrant::Code {
                code: code.clone(),
                redirect_uri: redirect_uri.clone(),
                code_verifier: code_verifier.clone(),
                resource: resource.clone(),
            },
            GrantTypeReq::RefreshToken {
                refresh_token,
                scope,
                resource,
            } => PublicGrant::Refresh {
                refresh_token: refresh_token.clone(),
                scope: scope.clone(),
                resource: resource.clone(),
            },
            _ => return None,
        };
        Some(Self {
            client_id,
            grant,
            proof: proof.clone(),
        })
    }
    fn into_request(self) -> (AccessTokenRequest, Vec<Vec<u8>>) {
        let grant_type = match self.grant {
            PublicGrant::Code {
                code,
                redirect_uri,
                code_verifier,
                resource,
            } => GrantTypeReq::AuthorizationCode {
                code,
                redirect_uri,
                code_verifier,
                resource,
            },
            PublicGrant::Refresh {
                refresh_token,
                scope,
                resource,
            } => GrantTypeReq::RefreshToken {
                refresh_token,
                scope,
                resource,
            },
        };
        (
            AccessTokenRequest {
                grant_type,
                client_post_auth: ClientPostAuth {
                    client_id: Some(self.client_id),
                    client_secret: None,
                },
            },
            vec![self.proof],
        )
    }
}

pub(crate) enum Delivery {
    /// No consuming-frame write was attempted.
    BeforeExecution,
    /// The authenticated receiver guarantees that it did not invoke execution.
    NotExecuted,
    /// A write was attempted: never retry, reroute or execute locally.
    Ambiguous,
    /// Includes ordinary public OAuth errors, with their original response.
    Executed(PublicResponse),
}

impl RelayState {
    pub(crate) async fn deliver(
        &self,
        domain: Uuid,
        target: &RoutingTarget,
        request: &AccessTokenRequest,
        proofs: &[Vec<u8>],
        event: Uuid,
    ) -> Delivery {
        let Ok(_permit) = self.outbound.try_acquire() else {
            return Delivery::BeforeExecution;
        };
        let Some(public_request) = PublicRequest::from_request(request, proofs) else {
            return Delivery::BeforeExecution;
        };
        let Some(generation) = self.current.read().await.clone() else {
            return Delivery::BeforeExecution;
        };
        let mut attempted = false;
        match timeout(
            DEADLINE,
            self.deliver_inner(
                generation,
                domain,
                target,
                public_request,
                event,
                &mut attempted,
            ),
        )
        .await
        {
            Ok(Ok(response)) => response,
            _ if attempted => Delivery::Ambiguous,
            _ => Delivery::BeforeExecution,
        }
    }

    async fn deliver_inner(
        &self,
        generation: Arc<Configuration>,
        domain: Uuid,
        target: &RoutingTarget,
        request: PublicRequest,
        event: Uuid,
        attempted: &mut bool,
    ) -> io::Result<Delivery> {
        let mut selected = None;
        let mut servers = std::collections::BTreeSet::new();
        let mut nonces = std::collections::BTreeSet::new();
        // Metadata probes carry no token bytes. Up to eight independent pinned
        // connections are probed concurrently, each with a one-second deadline.
        // The bounded directory therefore takes at most four probe waves, leaving
        // a consuming-response budget inside the ten-second operation deadline.
        // Only observed duplicate live identities reject a destination.
        use futures_util::{stream, StreamExt};
        let peers = generation.peers.clone();
        let mut probes = stream::iter(peers)
            .map(|peer| async move {
                timeout(PROBE_DEADLINE, async {
                    let mut connection = connect(&peer).await?;
                    write_frame(&mut connection, &Request::Metadata { version: VERSION }).await?;
                    match read_frame(&mut connection).await? {
                        Response::Metadata {
                            version: VERSION,
                            receiver,
                        } => Ok((connection, receiver)),
                        _ => Err(io::Error::other("unsupported relay metadata")),
                    }
                })
                .await
            })
            .buffer_unordered(MAX_PROBES);
        while let Some(result) = probes.next().await {
            let Ok(Ok((connection, receiver))) = result else {
                continue;
            };
            if receiver.domain != domain {
                continue;
            }
            if !servers.insert(receiver.server)
                || receiver
                    .dpop_nonce
                    .as_ref()
                    .is_some_and(|nonce| !nonces.insert(nonce.clone()))
            {
                return Err(io::Error::other("duplicate relay identity"));
            }
            let matches = match target {
                RoutingTarget::Code {
                    server,
                    approval_process,
                } => receiver.server == *server && receiver.approval_process == *approval_process,
                RoutingTarget::Refresh { nonce } => receiver.dpop_nonce.as_ref() == Some(nonce),
            };
            if matches {
                selected = Some((connection, receiver));
            }
        }
        let Some((mut connection, receiver)) = selected else {
            return Ok(Delivery::BeforeExecution);
        };
        let frame = encode_frame(&Request::TokenOnce {
            receiver,
            public_request: Box::new(request),
            audit_event: event,
        })?;
        // Linearise the one consuming dispatch under the current generation.
        // Release the in-memory guard before network I/O: withdrawal rejects new
        // attempts but cannot retract an already authorised in-flight dispatch.
        let current = self.current.read().await;
        if !current
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &generation))
        {
            return Ok(Delivery::BeforeExecution);
        }
        *attempted = true;
        #[cfg(test)]
        self.consuming_attempts
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        drop(current);
        write_encoded_frame(&mut connection, &frame).await?;
        match read_frame(&mut connection).await? {
            Response::NotExecuted(_) => Ok(Delivery::NotExecuted),
            Response::Executed(response) => Ok(Delivery::Executed(response)),
            _ => Err(io::Error::other("unexpected relay response")),
        }
    }

    pub(super) async fn serve(
        &self,
        mut connection: tokio_rustls::server::TlsStream<TcpStream>,
        leaf: CertificateDer<'static>,
        idms: Arc<IdmServer>,
        address: std::net::SocketAddr,
    ) {
        let Ok(_permit) = self.inbound.try_acquire() else {
            return;
        };
        let Some(generation) = self.current.read().await.clone() else {
            return;
        };
        if !self.authorised(&generation, &leaf).await {
            return;
        }
        // Never log frame payloads, credentials, token errors or decode details.
        let _ = timeout(DEADLINE, async {
            match read_frame(&mut connection).await? {
                Request::Metadata { version: VERSION } => {}
                _ => {
                    return write_frame(
                        &mut connection,
                        &Response::NotExecuted(NotExecuted::UnsupportedVersion),
                    )
                    .await
                }
            }
            let Ok(identity) = idms.oauth2_relay_identity().await else {
                return write_frame(
                    &mut connection,
                    &Response::NotExecuted(NotExecuted::Unavailable),
                )
                .await;
            };
            write_frame(
                &mut connection,
                &Response::Metadata {
                    version: VERSION,
                    receiver: identity.into(),
                },
            )
            .await?;
            let Request::TokenOnce {
                receiver,
                public_request,
                audit_event,
            } = read_frame(&mut connection).await?
            else {
                return write_frame(
                    &mut connection,
                    &Response::NotExecuted(NotExecuted::TargetMismatch),
                )
                .await;
            };
            if !kanidmd_lib::idm::oauth2::dynamic::is_dynamic(&public_request.client_id) {
                return write_frame(
                    &mut connection,
                    &Response::NotExecuted(NotExecuted::UnsupportedRequest),
                )
                .await;
            }
            // Recheck the active exact-leaf authority after waiting for delivery.
            // Hold only this in-memory generation guard across local execution;
            // no directory transaction or trust guard spans network I/O.
            let current = self.current.read().await;
            if !current.as_ref().is_some_and(|active| {
                Arc::ptr_eq(active, &generation)
                    && active.peers.iter().any(|peer| peer.exact_leaf == leaf)
            }) {
                drop(current);
                return write_frame(
                    &mut connection,
                    &Response::NotExecuted(NotExecuted::Unavailable),
                )
                .await;
            }
            let (request, proofs) = public_request.into_request();
            let auth = ClientAuthInfo::new(Source::Https(address.ip()), None, None, None, None);
            let outcome = crate::actors::v1_write::execute_oauth2_token_relay_local(
                &idms,
                &receiver.into(),
                auth,
                request,
                proofs,
                audit_event,
            )
            .await;
            drop(current);
            #[cfg(test)]
            if matches!(
                &outcome,
                kanidmd_lib::idm::oauth2::dynamic::relay::RelayExecution::Executed(_)
            ) {
                self.executions
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if self
                    .stall_response
                    .load(std::sync::atomic::Ordering::SeqCst)
                {
                    std::future::pending::<()>().await;
                }
                if self.lose_response.load(std::sync::atomic::Ordering::SeqCst) {
                    return Ok(());
                }
            }
            let response = match outcome {
                kanidmd_lib::idm::oauth2::dynamic::relay::RelayExecution::NotExecuted(_) => {
                    Response::NotExecuted(NotExecuted::TargetMismatch)
                }
                kanidmd_lib::idm::oauth2::dynamic::relay::RelayExecution::Executed(result) => {
                    Response::Executed(PublicResponse::from_result(result).await)
                }
            };
            write_frame(&mut connection, &response).await
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_oversized_header_without_waiting_for_body() {
        let mut input = (MAX_FRAME as u64 + 1).to_be_bytes().as_slice().to_owned();
        assert!(read_frame::<Request>(&mut input.as_slice()).await.is_err());
        input = 0_u64.to_be_bytes().to_vec();
        assert!(read_frame::<Request>(&mut input.as_slice()).await.is_err());
    }
    #[tokio::test]
    async fn bounded_metadata_roundtrip_and_unknown_version() {
        let request = Request::Metadata {
            version: VERSION + 1,
        };
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &request).await.unwrap();
        assert!(
            matches!(read_frame::<Request>(&mut bytes.as_slice()).await.unwrap(),
            Request::Metadata { version } if version == VERSION + 1)
        );
        assert!(encode_frame(&vec![0_u8; MAX_FRAME]).is_err());
    }
}

#[cfg(test)]
#[path = "oauth_relay_tests.rs"]
mod transport_tests;
