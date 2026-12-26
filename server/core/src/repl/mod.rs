use self::codec::{ConsumerRequest, SupplierResponse};
use crate::{config::ValidatedOauth2RelayConfig, CoreAction};
use config::{RepNodeConfig, ReplicationConfiguration};
use crypto_glue::{traits::EncodeDer, x509::Certificate};
use futures_util::{sink::SinkExt, stream::StreamExt};
use kanidmd_lib::{
    prelude::{duration_from_epoch_now, IdmServer},
    repl::proto::ConsumerState,
    server::QueryServerTransactionPublic,
};
use rustls::{
    client::ClientConfig,
    pki_types::{CertificateDer, PrivateKeyDer, ServerName},
    server::{ServerConfig, WebPkiClientVerifier},
    RootCertStore,
};
use std::{
    collections::{BTreeMap, VecDeque},
    net::SocketAddr,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::AsyncWriteExt,
    net::{TcpListener, TcpStream},
    sync::{broadcast, mpsc, oneshot, Mutex, MutexGuard, RwLock},
    task::JoinHandle,
    time::{interval, sleep, timeout},
};
use tokio_rustls::{client::TlsStream, TlsAcceptor, TlsConnector};
use tokio_util::codec::{Framed, FramedRead, FramedWrite};
use tracing::{error, Instrument};
use url::Url;
use uuid::Uuid;

mod codec;
pub(crate) mod config;
pub(crate) mod oauth_relay;
#[cfg(test)]
mod peer_tests;

/// The actual leaf verified by rustls, retained before the transport is split.
/// A successful TLS handshake alone is not permission to read directory data.
struct AuthenticatedPeer {
    leaf_certificate: CertificateDer<'static>,
}

impl AuthenticatedPeer {
    fn from_tls(stream: &tokio_rustls::server::TlsStream<TcpStream>) -> Option<Self> {
        stream
            .get_ref()
            .1
            .peer_certificates()
            .and_then(|chain| chain.first())
            .map(|leaf| Self {
                leaf_certificate: leaf.clone().into_owned(),
            })
    }

    fn can_read_entries(&self, data_consumers: &[CertificateDer<'static>]) -> bool {
        data_consumers.contains(&self.leaf_certificate)
    }
}

pub(crate) enum ReplCtrl {
    GetCertificate {
        respond: oneshot::Sender<Certificate>,
    },
    RenewCertificate {
        respond: oneshot::Sender<bool>,
    },
    RefreshConsumer {
        accepted: oneshot::Sender<oneshot::Receiver<()>>,
        restore_schema_from: Option<Url>,
    },
}

#[derive(Debug, Clone)]
enum ReplConsumerCtrl {
    Stop,
    Refresh {
        coordination: Arc<Mutex<RefreshCoordination>>,
        restore_schema_from: Option<Url>,
    },
}

#[derive(Debug)]
struct RefreshCoordination {
    accepted: Option<oneshot::Sender<oneshot::Receiver<()>>>,
    completed: Option<oneshot::Sender<()>>,
}

impl RefreshCoordination {
    fn new(accepted: oneshot::Sender<oneshot::Receiver<()>>) -> Self {
        Self {
            accepted: Some(accepted),
            completed: None,
        }
    }

    fn can_attempt(&self) -> bool {
        self.accepted
            .as_ref()
            .is_some_and(|accepted| !accepted.is_closed())
            || self
                .completed
                .as_ref()
                .is_some_and(|completed| !completed.is_closed())
    }

    // A successful send takes ownership of reporting the transaction outcome.
    // Closing the receiver before this send cancels the pending operation.
    fn accept(&mut self) -> bool {
        if let Some(accepted) = self.accepted.take() {
            let (completed, outcome) = oneshot::channel();
            if accepted.send(outcome).is_ok() {
                self.completed = Some(completed);
            }
        }
        self.completed
            .as_ref()
            .is_some_and(|completed| !completed.is_closed())
    }

    fn finish(&mut self) {
        if let Some(completed) = self.completed.take() {
            if completed.send(()).is_err() {
                warn!("Unable to signal to caller that refresh has completed.");
            }
        }
    }
}

fn is_isolated_recovery_supplier(nodes: &BTreeMap<Url, RepNodeConfig>, supplier: &Url) -> bool {
    let mut suppliers = nodes.iter().filter(|(_, node)| {
        matches!(
            node,
            RepNodeConfig::Pull { .. } | RepNodeConfig::MutualPull { .. }
        )
    });
    matches!(
        (suppliers.next(), suppliers.next()),
        (Some((origin, RepNodeConfig::Pull { .. })), None) if origin == supplier
    )
}

pub(crate) struct ReplicationServerHandles {
    pub repl_handle: tokio::task::JoinHandle<()>,
    pub ctrl_tx: mpsc::Sender<ReplCtrl>,
}

pub(crate) async fn create_repl_server(
    idms: Arc<IdmServer>,
    repl_config: &ReplicationConfiguration,
    relay_config: Option<&ValidatedOauth2RelayConfig>,
    oauth_relay: Arc<oauth_relay::RelayState>,
    rx: broadcast::Receiver<CoreAction>,
) -> Result<ReplicationServerHandles, ()> {
    // We need to start the tcp listener. This will persist over ssl reloads!
    let listener = TcpListener::bind(&repl_config.bindaddress)
        .await
        .map_err(|e| {
            error!(
                "Could not bind to replication address {} -> {:?}",
                repl_config.bindaddress, e
            );
        })?;

    // Create the control channel. Use a low msg count, there won't be that much going on.
    let (ctrl_tx, ctrl_rx) = mpsc::channel(4);

    // We need to start the tcp listener. This will persist over ssl reloads!
    info!(
        "Starting replication interface https://{} ...",
        repl_config.bindaddress
    );
    let repl_handle: JoinHandle<()> = tokio::spawn(repl_acceptor(
        listener,
        idms,
        repl_config.clone(),
        relay_config.cloned(),
        oauth_relay,
        rx,
        ctrl_rx,
    ));

    info!("Created replication interface");
    Ok(ReplicationServerHandles {
        repl_handle,
        ctrl_tx,
    })
}

#[instrument(level = "debug", skip_all)]
/// This returns the remote address that worked, so you can try that first next time
async fn repl_consumer_connect_supplier(
    server_name: &ServerName<'static>,
    sock_addrs: &[SocketAddr],
    tls_connector: &TlsConnector,
    consumer_conn_settings: &ConsumerConnSettings,
) -> Option<(
    SocketAddr,
    Framed<TlsStream<TcpStream>, codec::ConsumerCodec>,
)> {
    // This is pretty gnarly, but we need to loop to try out each socket addr.
    for sock_addr in sock_addrs {
        debug!(
            "Attempting to connect to {} replica via {}",
            server_name.to_str(),
            sock_addr
        );

        let tcpstream = match timeout(
            consumer_conn_settings.replica_connect_timeout,
            TcpStream::connect(sock_addr),
        )
        .await
        {
            Ok(Ok(tc)) => {
                trace!("Connection established to peer on {:?}", sock_addr);
                tc
            }
            Ok(Err(err)) => {
                debug!(?err, "Failed to connect to {}", sock_addr);
                continue;
            }
            Err(_) => {
                debug!("Timeout connecting to {}", sock_addr);
                continue;
            }
        };

        let tlsstream = match timeout(
            consumer_conn_settings.replica_connect_timeout,
            tls_connector.connect(server_name.to_owned(), tcpstream),
        )
        .await
        {
            Ok(Ok(ta)) => ta,
            Ok(Err(e)) => {
                error!("Replication client TLS setup error, continuing -> {:?}", e);
                continue;
            }
            Err(_) => {
                debug!("Timeout establishing TLS to {}", sock_addr);
                continue;
            }
        };

        let supplier_conn = Framed::new(
            tlsstream,
            codec::ConsumerCodec::new(consumer_conn_settings.max_frame_bytes),
        );
        // "hey this one worked, try it first next time!"
        return Some((sock_addr.to_owned(), supplier_conn));
    }

    error!(
        "Unable to connect to supplier, tried to connect to {:?}",
        sock_addrs
    );
    None
}

async fn repl_consumer_disconnect_supplier(
    supplier_conn: Framed<TlsStream<TcpStream>, codec::ConsumerCodec>,
    consumer_conn_settings: &ConsumerConnSettings,
) {
    let mut tls_stream = supplier_conn.into_inner();

    match timeout(
        consumer_conn_settings.replica_connect_timeout,
        tls_stream.shutdown(),
    )
    .await
    {
        Ok(Ok(_)) => debug!("Connection closed successfully"),
        Ok(Err(tls_err)) => warn!(?tls_err, "Unable to cleanly shutdown TLS client connection"),
        Err(_) => error!("Timeout attempting to close connection"),
    }
}

/// This returns the socket address that worked, so you can try that first next time
#[instrument(
    level="info",
    skip(refresh_coord, tls_connector, idms, consumer_conn_settings),
    fields(eventid = Uuid::new_v4().to_string(), server_name = %server_name.to_str())
)]
async fn repl_run_consumer_refresh(
    refresh_coord: Arc<Mutex<RefreshCoordination>>,
    server_name: &ServerName<'static>,
    sock_addrs: &[SocketAddr],
    tls_connector: &TlsConnector,
    idms: &IdmServer,
    consumer_conn_settings: &ConsumerConnSettings,
    allow_schema_rollback: bool,
) -> Result<Option<SocketAddr>, ()> {
    // Take the refresh lock. Note that every replication consumer *should* end up here
    // behind this lock, but only one can proceed. This is what we want!

    let refresh_coord_guard = refresh_coord.lock().await;

    if !refresh_coord_guard.can_attempt() {
        trace!("Refresh request has finished or was cancelled.");
        return Ok(None);
    }

    // Okay, we need to proceed. Open the connection.
    let (addr, mut supplier_conn) = repl_consumer_connect_supplier(
        server_name,
        sock_addrs,
        tls_connector,
        consumer_conn_settings,
    )
    .await
    .ok_or(())?;

    let result = repl_run_consumer_refresh_inner(
        addr,
        &mut supplier_conn,
        refresh_coord_guard,
        idms,
        consumer_conn_settings,
        allow_schema_rollback,
    )
    .await;

    // disconnect the connection if possible.
    repl_consumer_disconnect_supplier(supplier_conn, consumer_conn_settings).await;

    result
}

async fn repl_run_consumer_refresh_inner(
    addr: SocketAddr,
    supplier_conn: &mut Framed<TlsStream<TcpStream>, codec::ConsumerCodec>,
    mut refresh_coord_guard: MutexGuard<'_, RefreshCoordination>,
    idms: &IdmServer,
    consumer_conn_settings: &ConsumerConnSettings,
    allow_schema_rollback: bool,
) -> Result<Option<SocketAddr>, ()> {
    // If we fail at any point, just RETURN because this leaves the next task to attempt, or
    // the channel drops and that tells the caller this failed.

    match timeout(
        consumer_conn_settings.replica_connect_timeout,
        supplier_conn.send(ConsumerRequest::Refresh),
    )
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            error!(?err, "consumer encode error, unable to continue.");
            return Err(());
        }
        Err(_) => {
            error!("consumer request timeout error, unable to continue.");
            return Err(());
        }
    };

    let refresh = match timeout(
        consumer_conn_settings.replica_connect_timeout,
        supplier_conn.next(),
    )
    .await
    {
        Ok(Some(Ok(SupplierResponse::Refresh(changes)))) => {
            // Success - return to bypass the error message.
            changes
        }
        Ok(Some(Ok(SupplierResponse::Pong))) | Ok(Some(Ok(SupplierResponse::Incremental(_)))) => {
            error!("Supplier Response contains invalid State");
            return Err(());
        }
        Ok(Some(Err(codec_err))) => {
            error!(?codec_err, "Consumer decode error, unable to continue.");
            return Err(());
        }
        Ok(None) => {
            error!("Connection closed");
            return Err(());
        }
        Err(_) => {
            error!("consumer response timeout error, unable to continue.");
            return Err(());
        }
    };

    // Exclude request snapshots and incremental applies while replacing their
    // underlying database. Take this guard before taking a database ticket.
    let mut generation = consumer_conn_settings.generation.write().await;
    let mut write_txn = idms
        .proxy_write(duration_from_epoch_now())
        .await
        .map_err(|err| error!(?err, "Consumer was not able to start refresh."))?;
    if !refresh_coord_guard.accept() {
        trace!("Refresh request was cancelled before applying changes.");
        return Ok(None);
    }

    let applied = if allow_schema_rollback {
        write_txn.qs_write.consumer_apply_backup_refresh(refresh)
    } else {
        write_txn.qs_write.consumer_apply_refresh(refresh)
    };
    // Keep the completion sender in the coordination state on failure so an
    // ordinary refresh can still try another supplier and report its outcome.
    applied
        .and_then(|()| write_txn.commit())
        .map_err(|err| error!(?err, "Consumer was not able to apply refresh."))?;
    *generation = generation.wrapping_add(1);
    refresh_coord_guard.finish();

    // Here the coord guard will drop and every other task proceeds.

    info!("Replication refresh was successful.");
    Ok(Some(addr))
}

#[instrument(
    level="info",
    skip(tls_connector, idms, consumer_conn_settings, server_name),
    fields(eventid = Uuid::new_v4().to_string(), server_name = %server_name.to_str())
)]
async fn repl_run_consumer(
    server_name: &ServerName<'static>,
    sock_addrs: &[SocketAddr],
    tls_connector: &TlsConnector,
    automatic_refresh: bool,
    idms: &IdmServer,
    consumer_conn_settings: &ConsumerConnSettings,
    task_tx: &mut broadcast::Sender<ReplConsumerCtrl>,
) -> Option<SocketAddr> {
    let (socket_addr, mut supplier_conn) = repl_consumer_connect_supplier(
        server_name,
        sock_addrs,
        tls_connector,
        consumer_conn_settings,
    )
    .await?;

    let result = repl_run_consumer_inner(
        socket_addr,
        &mut supplier_conn,
        idms,
        automatic_refresh,
        consumer_conn_settings,
        task_tx,
    )
    .await;

    repl_consumer_disconnect_supplier(supplier_conn, consumer_conn_settings).await;

    result
}

async fn repl_run_consumer_inner(
    socket_addr: SocketAddr,
    supplier_conn: &mut Framed<TlsStream<TcpStream>, codec::ConsumerCodec>,
    idms: &IdmServer,
    automatic_refresh: bool,
    consumer_conn_settings: &ConsumerConnSettings,
    task_tx: &mut broadcast::Sender<ReplConsumerCtrl>,
) -> Option<SocketAddr> {
    // Perform incremental.
    let (generation, consumer_ruv_range) = {
        let generation = consumer_conn_settings.generation.read().await;
        let consumer_state = idms
            .proxy_read()
            .await
            .and_then(|mut read_txn| read_txn.qs_read.consumer_get_state());
        match consumer_state {
            Ok(ruv_range) => (*generation, ruv_range),
            Err(err) => {
                error!(
                    ?err,
                    "consumer ruv range could not be accessed, unable to continue."
                );
                return None;
            }
        }
    };

    match timeout(
        consumer_conn_settings.replica_connect_timeout,
        supplier_conn.send(ConsumerRequest::Incremental(consumer_ruv_range)),
    )
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            error!(?err, "consumer encode error, unable to continue.");
            return None;
        }
        Err(_) => {
            error!("consumer request timeout, unable to continue");
            return None;
        }
    };

    let changes = match timeout(
        consumer_conn_settings.replica_connect_timeout,
        supplier_conn.next(),
    )
    .await
    {
        Ok(Some(Ok(SupplierResponse::Incremental(changes)))) => changes,
        Ok(Some(Ok(SupplierResponse::Pong))) | Ok(Some(Ok(SupplierResponse::Refresh(_)))) => {
            error!("Supplier Response contains invalid state");
            return None;
        }
        Ok(Some(Err(err))) => {
            error!(?err, "Consumer decode error, unable to continue.");
            return None;
        }
        Ok(None) => {
            error!("Consumer connection closed, unable to continue.");
            return None;
        }

        Err(_) => {
            error!("consumer response timeout, unable to continue");
            return None;
        }
    };

    // Now apply the changes if possible
    let consumer_state = {
        let Some(_generation_guard) = consumer_conn_settings
            .incremental_apply_guard(generation)
            .await
        else {
            debug!("Discarding an incremental response requested before a successful refresh.");
            return None;
        };
        let ct = duration_from_epoch_now();
        match idms.proxy_write(ct).await.and_then(|mut write_txn| {
            write_txn
                .qs_write
                .consumer_apply_changes(changes)
                .and_then(|cs| write_txn.commit().map(|()| cs))
        }) {
            Ok(state) => state,
            Err(err) => {
                error!(?err, "Consumer was not able to apply changes.");
                return None;
            }
        }
    };

    match consumer_state {
        ConsumerState::Ok => {
            info!("Incremental Replication Success");
            // return to bypass the failure message.
            Some(socket_addr)
        }
        // A refusal is neither a successful exchange nor a request to refresh this node.
        ConsumerState::UnwillingToSupply => None,
        ConsumerState::RefreshRequired => {
            if automatic_refresh {
                warn!("Consumer is out of date and must be refreshed. This will happen *now*.");

                let (tx, rx) = oneshot::channel();
                let refresh_coord = Arc::new(Mutex::new(RefreshCoordination::new(tx)));

                if task_tx
                    .send(ReplConsumerCtrl::Refresh {
                        coordination: refresh_coord,
                        restore_schema_from: None,
                    })
                    .is_err()
                {
                    error!("Unable to begin replication consumer refresh, tasks are unable to be notified.");
                } else {
                    tokio::spawn(async move {
                        let completed = match rx.await {
                            Ok(outcome) => outcome.await.is_ok(),
                            Err(_) => false,
                        };
                        if completed {
                            info!("replication consumer refresh complete!");
                        } else {
                            warn!("refresh task was lost with no response!");
                        }
                    });
                }

                None
            } else {
                error!("Consumer is out of date and must be refreshed. You must manually resolve this situation.");
                None
            }
        }
    }
}

#[derive(Debug, Clone)]
struct ConsumerConnSettings {
    max_frame_bytes: usize,
    task_poll_interval: Duration,
    replica_connect_timeout: Duration,
    generation: Arc<RwLock<u64>>,
}

impl ConsumerConnSettings {
    async fn incremental_apply_guard(
        &self,
        generation: u64,
    ) -> Option<tokio::sync::RwLockReadGuard<'_, u64>> {
        let guard = self.generation.read().await;
        (*guard == generation).then_some(guard)
    }
}

#[allow(clippy::too_many_arguments)]
async fn repl_task(
    origin: Url,

    client_key: PrivateKeyDer<'static>,
    client_cert: CertificateDer<'static>,
    supplier_cert: CertificateDer<'static>,

    consumer_conn_settings: ConsumerConnSettings,
    mut task_rx: broadcast::Receiver<ReplConsumerCtrl>,
    mut task_tx: broadcast::Sender<ReplConsumerCtrl>,
    automatic_refresh: bool,
    idms: Arc<IdmServer>,
) {
    if origin.scheme() != "repl" {
        error!("Replica origin is not repl:// - refusing to proceed.");
        return;
    }

    let domain = match origin.domain() {
        Some(d) => d,
        None => {
            error!("Replica origin does not have a valid domain name, unable to proceed. Perhaps you tried to use an ip address?");
            return;
        }
    };

    let Ok(server_name) = ServerName::try_from(domain.to_owned()) else {
        error!("Replica origin does not have a valid domain name, unable to proceed.");
        return;
    };

    // Add the supplier cert.
    // ⚠️  note that here we need to build a new cert store. This is because
    // we want to pin a single certificate!
    let mut root_cert_store = RootCertStore::empty();
    if let Err(err) = root_cert_store.add(supplier_cert) {
        error!(?err, "Replica supplier cert invalid.");
        return;
    };

    let provider = rustls::crypto::aws_lc_rs::default_provider().into();

    let tls_client_config = match ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .and_then(|builder| {
            builder
                .with_root_certificates(root_cert_store)
                .with_client_auth_cert(vec![client_cert], client_key)
        }) {
        Ok(ccb) => ccb,
        Err(err) => {
            error!(?err, "Unable to build TLS client configuration");
            return;
        }
    };

    let tls_connector = TlsConnector::from(Arc::new(tls_client_config));

    let mut repl_interval = interval(consumer_conn_settings.task_poll_interval);

    info!("Replica task for {} has started.", origin);

    // we keep track of the "last known good" socketaddr so we can try that first next time.
    let mut last_working_address: Option<SocketAddr> = None;

    // Okay, all the parameters are set up. Now we replicate on our interval.
    loop {
        // we resolve the DNS entry to the ip:port each time we attempt a connection to avoid stale
        // DNS issues, ref #3188. If we are unable to resolve the address, we backoff and try again
        // as in something like docker the address may change frequently.
        //
        // Note, if DNS isn't available, we can proceed with the last used working address too. This
        // prevents DNS (or lack thereof) from causing a replication outage.
        let mut sorted_socket_addrs = vec![];

        // If the target address worked last time, then let's use it this time!
        if let Some(addr) = last_working_address {
            debug!(?last_working_address);
            sorted_socket_addrs.push(addr);
        };

        // Default to port 443 if not set in the origin
        match origin.socket_addrs(|| Some(443)) {
            Ok(mut socket_addrs) => {
                // Make every address unique.
                socket_addrs.sort_unstable();
                socket_addrs.dedup();

                // The only possible conflict is with the last working address,
                // so lets just check that.
                socket_addrs.into_iter().for_each(|addr| {
                    if Some(&addr) != last_working_address.as_ref() {
                        // Not already present, append
                        sorted_socket_addrs.push(addr);
                    }
                });
            }
            Err(err) => {
                if let Some(addr) = last_working_address {
                    warn!(
                        ?err,
                        "Unable to resolve '{origin}' to ip:port, using last known working address '{addr}'"
                    );
                } else {
                    warn!(?err, "Unable to resolve '{origin}' to ip:port.");
                }
            }
        };

        tokio::select! {
            Ok(task) = task_rx.recv() => {
                match task {
                    ReplConsumerCtrl::Stop => break,
                    ReplConsumerCtrl::Refresh { coordination, restore_schema_from } => {
                        if let Some(supplier) = &restore_schema_from {
                            if supplier != &origin {
                                continue;
                            }
                            warn!(%supplier, "operator selected backup supplier for schema recovery");
                        }
                        last_working_address = (repl_run_consumer_refresh(
                            coordination,
                            &server_name,
                            &sorted_socket_addrs,
                            &tls_connector,
                            &idms,
                            &consumer_conn_settings,
                            restore_schema_from.is_some(),
                        )
                        .await).unwrap_or_default();
                    }
                }
            }
            _ = repl_interval.tick() => {
                if sorted_socket_addrs.is_empty() {
                    continue;
                }
                // Interval passed, attempt a replication run.
                repl_run_consumer(
                    &server_name,
                    &sorted_socket_addrs,
                    &tls_connector,
                    automatic_refresh,
                    &idms,
                    &consumer_conn_settings,
                    &mut task_tx
                )
                .await;
            }
        }
    }

    info!("Replica task for {} has stopped.", origin);
}

#[instrument(level = "debug", skip_all)]
#[allow(clippy::too_many_arguments)]
async fn handle_repl_conn(
    max_frame_bytes: usize,
    tcpstream: TcpStream,
    client_address: SocketAddr,
    tls_acceptor: TlsAcceptor,
    idms: Arc<IdmServer>,
    data_consumers: Arc<[CertificateDer<'static>]>,
    relay_receivers: Arc<[CertificateDer<'static>]>,
    oauth_relay: Arc<oauth_relay::RelayState>,
) {
    debug!(?client_address, "replication client connected 🛫");

    let tlsstream = match tls_acceptor.accept(tcpstream).await {
        Ok(ta) => ta,
        Err(err) => {
            error!(?err, "Replication TLS setup error, disconnecting client");
            return;
        }
    };

    let Some(peer) = AuthenticatedPeer::from_tls(&tlsstream) else {
        error!("Replication TLS peer has no verified leaf certificate, disconnecting client");
        return;
    };

    if tlsstream.get_ref().1.alpn_protocol() == Some(oauth_relay::ALPN) {
        oauth_relay
            .serve(tlsstream, peer.leaf_certificate, idms, client_address)
            .await;
        return;
    }
    // Once relay roots are present, TLS may authenticate a child issued by a
    // relay peer's key. Require an exact data pin before the large legacy
    // decoder, including Ping; matching only the configured relay leaves would
    // miss such children. With no relay trust, legacy Ping behavior is unchanged.
    // Per-operation exact data pins below still protect every directory read.
    if !relay_receivers.is_empty() && !peer.can_read_entries(&data_consumers) {
        warn!("TLS peer without an exact data pin attempted ordinary replication while relay trust is enabled");
        return;
    }
    let (r, w) = tokio::io::split(tlsstream);
    let mut r = FramedRead::new(r, codec::SupplierCodec::new(max_frame_bytes));
    let mut w = FramedWrite::new(w, codec::SupplierCodec::new(max_frame_bytes));

    while let Some(codec_msg) = r.next().await {
        let request = match codec_msg {
            Ok(request) => request,
            Err(err) => {
                error!(?err, "supplier decode error, unable to continue.");
                break;
            }
        };

        // Trust for another purpose must never silently confer replication reads.
        // This is the existing pull configuration's connection-lifetime snapshot.
        if matches!(
            request,
            ConsumerRequest::Incremental(_) | ConsumerRequest::Refresh
        ) && !peer.can_read_entries(&data_consumers)
        {
            warn!("Replication data request denied for authenticated TLS peer");
            break;
        }

        match request {
            ConsumerRequest::Ping => {
                debug!("consumer requested ping");
                if let Err(err) = w.send(SupplierResponse::Pong).await {
                    error!(?err, "supplier encode error, unable to continue.");
                    break;
                }
            }
            ConsumerRequest::Incremental(consumer_ruv_range) => {
                let changes = match idms.proxy_read().await.and_then(|mut read_txn| {
                    read_txn
                        .qs_read
                        .supplier_provide_changes(consumer_ruv_range)
                }) {
                    Ok(changes) => changes,
                    Err(err) => {
                        error!(?err, "supplier provide changes failed.");
                        break;
                    }
                };

                if let Err(err) = w.send(SupplierResponse::Incremental(changes)).await {
                    error!(?err, "supplier encode error, unable to continue.");
                    break;
                }
            }
            ConsumerRequest::Refresh => {
                let changes = match idms
                    .proxy_read()
                    .await
                    .and_then(|mut read_txn| read_txn.qs_read.supplier_provide_refresh())
                {
                    Ok(changes) => changes,
                    Err(err) => {
                        error!(?err, "supplier provide refresh failed.");
                        break;
                    }
                };

                if let Err(err) = w.send(SupplierResponse::Refresh(changes)).await {
                    error!(?err, "supplier encode error, unable to continue.");
                    break;
                }
            }
        }
    }

    debug!(?client_address, "replication client disconnected 🛬");
}

/// TLS connection trust is the deduplicated union of two independent purposes.
/// This helper never changes either purpose's exact-leaf authorization set.
fn replication_acceptor(
    key: &PrivateKeyDer<'static>,
    cert: &CertificateDer<'static>,
    data_consumers: &[CertificateDer<'static>],
    relay_receivers: &[CertificateDer<'static>],
) -> Result<Option<TlsAcceptor>, ()> {
    let mut leaves = Vec::new();
    for leaf in data_consumers.iter().chain(relay_receivers) {
        if !leaves.contains(leaf) {
            leaves.push(leaf.clone());
        }
    }
    if leaves.is_empty() {
        warn!(
            "No replication or OAuth relay client certs are available; connections will be ignored"
        );
        return Ok(None);
    }
    let mut roots = RootCertStore::empty();
    for leaf in leaves {
        roots.add(leaf).map_err(|err| {
            error!(
                ?err,
                "Unable to add replication listener client certificate root"
            );
        })?;
    }
    let provider: Arc<_> = rustls::crypto::aws_lc_rs::default_provider().into();
    let verifier = WebPkiClientVerifier::builder_with_provider(roots.into(), provider.clone())
        .build()
        .map_err(|err| {
            error!(
                ?err,
                "Unable to configure replication listener client certificate verifier"
            );
        })?;
    let mut config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .and_then(|builder| {
            builder
                .with_client_cert_verifier(verifier)
                .with_single_cert(vec![cert.clone()], key.clone_key())
        })
        .map_err(|err| {
            error!(?err, "Unable to configure replication listener TLS server");
        })?;
    config.alpn_protocols = vec![oauth_relay::ALPN.to_vec()];
    Ok(Some(TlsAcceptor::from(Arc::new(config))))
}

/// This is the main acceptor for the replication server.
async fn repl_acceptor(
    listener: TcpListener,
    idms: Arc<IdmServer>,
    repl_config: ReplicationConfiguration,
    relay_config: Option<ValidatedOauth2RelayConfig>,
    oauth_relay: Arc<oauth_relay::RelayState>,
    mut rx: broadcast::Receiver<CoreAction>,
    mut ctrl_rx: mpsc::Receiver<ReplCtrl>,
) {
    info!("Starting Replication Acceptor ...");
    // Persistent parts
    // These all probably need changes later ...
    let replica_connect_timeout = Duration::from_secs(5);
    let mut retry_timeout = Duration::from_secs(1);
    let max_frame_bytes = 268435456;

    let consumer_conn_settings = ConsumerConnSettings {
        max_frame_bytes,
        task_poll_interval: repl_config.get_task_poll_interval(),
        replica_connect_timeout,
        generation: Arc::new(RwLock::new(0)),
    };

    // Setup a broadcast to control our tasks.
    let (task_tx, task_rx1) = broadcast::channel(1);
    // Note, we drop this task here since each task will re-subscribe. That way the
    // broadcast doesn't jam up because we aren't draining this task.
    drop(task_rx1);
    let mut task_handles = VecDeque::new();

    // Create another broadcast to control the replication tasks and their need to reload.

    // Spawn a KRC communication task?

    // In future we need to update this from the KRC if configured, and we default this
    // to "empty". But if this map exists in the config, we have to always use that.
    let replication_node_map = repl_config.manual.clone();
    let domain_name = match repl_config.origin.domain() {
        Some(n) => n.to_string(),
        None => {
            error!("Unable to start replication, replication origin does not contain a valid domain name.");
            return;
        }
    };

    // This needs to have an event loop that can respond to changes.
    // For now we just design it to reload ssl if the map changes internally.
    'event: loop {
        // Don't block shutdowns while we are waiting here.
        tokio::select! {
            Ok(action) = rx.recv() => {
                match action {
                    CoreAction::Shutdown => break 'event,
                    CoreAction::Reload => {}
                }
            }
            _ = sleep(retry_timeout) => {}
        }

        // The timeout is initially small, we increase it here to prevent spinning too much.
        retry_timeout = Duration::from_secs(60);

        oauth_relay.withdraw().await;
        info!("Starting replication reload ...");
        // Tell existing tasks to shutdown.
        // Note: We ignore the result here since an err can occur *if* there are
        // no tasks currently listening on the channel.
        info!("Stopping {} Replication Tasks ...", task_handles.len());
        debug_assert!(task_handles.len() >= task_tx.receiver_count());
        let _ = task_tx.send(ReplConsumerCtrl::Stop);
        for task_handle in task_handles.drain(..) {
            // Let each task join.
            let res: Result<(), _> = task_handle.await;
            if res.is_err() {
                warn!("Failed to join replication task, continuing ...");
            }
        }

        // Now we can start to re-load configurations and setup our client tasks
        // as well.

        // Get our private key / cert.
        let res = {
            let ct = duration_from_epoch_now();
            idms.proxy_write(ct).await.and_then(|mut idms_prox_write| {
                idms_prox_write
                    .qs_write
                    .supplier_get_key_cert(&domain_name)
                    .and_then(|res| idms_prox_write.commit().map(|()| res))
            })
        };

        let (server_key, server_cert) = match res {
            Ok(r) => r,
            Err(err) => {
                error!(?err, "CRITICAL: Unable to access supplier certificate/key.");
                continue 'event;
            }
        };

        info!(
            replication_cert_not_before = ?server_cert.tbs_certificate().validity().not_before,
            replication_cert_not_after = ?server_cert.tbs_certificate().validity().not_after,
        );

        // rustls expects these to be der
        let Ok(server_key_der) = PrivateKeyDer::try_from(server_key.as_bytes().to_vec()) else {
            error!("CRITICAL: Unable to convert server key from DER.");
            continue 'event;
        };

        let Ok(server_cert_der) = server_cert.to_der().map(CertificateDer::from) else {
            error!("CRITICAL: Unable to convert server cert to DER.");
            continue 'event;
        };

        let mut client_certs = Vec::new();

        // For each node in the map, either spawn a task to pull from that node,
        // or setup the node as allowed to pull from us.
        for (origin, node) in replication_node_map.iter() {
            // Setup client certs
            match node {
                RepNodeConfig::MutualPull {
                    partner_cert: consumer_cert,
                    automatic_refresh: _,
                }
                | RepNodeConfig::AllowPull { consumer_cert } => {
                    let Ok(consumer_cert_der) = consumer_cert.to_der().map(CertificateDer::from)
                    else {
                        warn!("WARNING: Unable to convert client cert to DER.");
                        continue 'event;
                    };

                    client_certs.push(consumer_cert_der)
                }
                RepNodeConfig::Pull {
                    supplier_cert: _,
                    automatic_refresh: _,
                } => {}
            };

            match node {
                RepNodeConfig::MutualPull {
                    partner_cert: supplier_cert,
                    automatic_refresh,
                }
                | RepNodeConfig::Pull {
                    supplier_cert,
                    automatic_refresh,
                } => {
                    let Ok(supplier_cert_der) = supplier_cert.to_der().map(CertificateDer::from)
                    else {
                        warn!("WARNING: Unable to convert client cert to DER.");
                        continue 'event;
                    };

                    let task_rx = task_tx.subscribe();
                    let task_tx_c = task_tx.clone();

                    let handle: JoinHandle<()> = tokio::spawn(repl_task(
                        origin.clone(),
                        server_key_der.clone_key(),
                        server_cert_der.clone(),
                        supplier_cert_der.clone(),
                        consumer_conn_settings.clone(),
                        task_rx,
                        task_tx_c,
                        *automatic_refresh,
                        idms.clone(),
                    ));

                    task_handles.push_back(handle);
                    debug_assert_eq!(task_handles.len(), task_tx.receiver_count());
                }
                RepNodeConfig::AllowPull { consumer_cert: _ } => {}
            };
        }

        // Entry-read authority is captured before adding relay-only TLS trust.
        // Outbound replication tasks above retain their original supplier pins.
        let data_consumers: Arc<[CertificateDer<'static>]> = client_certs.into();
        let mut relay_generation = match oauth_relay::RelayState::prepare(
            relay_config.as_ref(),
            &server_key_der,
            &server_cert_der,
        ) {
            Ok(generation) => generation,
            Err(()) => {
                error!("Unable to prepare OAuth relay credentials; relay remains withdrawn");
                None
            }
        };
        let mut relay_receivers: Arc<[CertificateDer<'static>]> = relay_generation
            .as_ref()
            .map(|generation| generation.receive_leaves())
            .unwrap_or_default()
            .into();
        let tls_acceptor = match replication_acceptor(
            &server_key_der,
            &server_cert_der,
            &data_consumers,
            &relay_receivers,
        ) {
            Ok(acceptor) => acceptor,
            Err(()) if relay_generation.is_some() => {
                // Relay failure must not take ordinary replication out of service.
                error!("Unable to configure OAuth relay TLS trust; relay remains withdrawn");
                relay_generation = None;
                relay_receivers = Arc::from([]);
                let Ok(acceptor) =
                    replication_acceptor(&server_key_der, &server_cert_der, &data_consumers, &[])
                else {
                    error!("Unable to configure replication TLS acceptor; will retry");
                    continue 'event;
                };
                acceptor
            }
            Err(()) => {
                error!("Unable to configure replication TLS acceptor; will retry");
                continue 'event;
            }
        };
        // The listener is already bound and every trust/directory artifact is
        // complete. Publication is atomic; omitted explicit peers stay disabled.
        oauth_relay.publish(relay_generation).await;

        // IMPORTANT: We have to drop the retry timeout else the renew
        // cert times out. This is a HACK until I swap in the new actors
        // framework.
        retry_timeout = Duration::from_secs(1);

        'event_inner: loop {
            // This is great to diagnose when spans are entered or present and they capture
            // things incorrectly.
            // eprintln!("🔥 C ---> {:?}", tracing::Span::current());
            let eventid = Uuid::new_v4();

            tokio::select! {
                Ok(action) = rx.recv() => {
                    match action {
                        CoreAction::Shutdown => break 'event,
                        CoreAction::Reload => { oauth_relay.withdraw().await; continue 'event; },
                    }
                }
                Some(ctrl_msg) = ctrl_rx.recv() => {
                    match ctrl_msg {
                        ReplCtrl::GetCertificate {
                            respond
                        } => {
                            let _span = debug_span!("supplier_accept_loop", uuid = ?eventid).entered();
                            if respond.send(server_cert.clone()).is_err() {
                                warn!("Server certificate was requested, but requsetor disconnected");
                            } else {
                                trace!("Sent server certificate via control channel");
                            }
                            continue 'event_inner
                        }
                        ReplCtrl::RenewCertificate {
                            respond
                        } => {
                            oauth_relay.withdraw().await;
                            let span = debug_span!("supplier_accept_loop", uuid = ?eventid);
                            async {
                                debug!("renewing replication certificate ...");
                                // Renew the cert.
                                let res = {
                                    let ct = duration_from_epoch_now();
                                    idms.proxy_write(ct).await
                                        .and_then(|mut idms_prox_write|
                                    idms_prox_write
                                        .qs_write
                                        .supplier_renew_key_cert(&domain_name)
                                        .and_then(|res| idms_prox_write.commit().map(|()| res))
                                        )
                                };

                                let success = res.is_ok();

                                if let Err(err) = res {
                                    error!(?err, "failed to renew server certificate");
                                }

                                if respond.send(success).is_err() {
                                    warn!("Server certificate renewal was requested, but requester disconnected!");
                                } else {
                                    trace!("Sent server certificate renewal status via control channel");
                                }
                            }
                            .instrument(span)
                            .await;

                            // Start a reload.
                            continue 'event;
                        }
                        ReplCtrl::RefreshConsumer {
                            accepted,
                            restore_schema_from,
                        } => {
                            if let Some(supplier) = &restore_schema_from {
                                if !is_isolated_recovery_supplier(&replication_node_map, supplier) {
                                    error!(%supplier, "schema recovery requires the selected supplier to be the only outbound link, configured as pull");
                                    continue 'event_inner;
                                }
                            }

                            let refresh_coord = Arc::new(Mutex::new(RefreshCoordination::new(accepted)));

                            if task_tx.send(ReplConsumerCtrl::Refresh {
                                coordination: refresh_coord,
                                restore_schema_from,
                            }).is_err() {
                                error!("Unable to begin replication consumer refresh, tasks are unable to be notified.");
                            }

                            continue 'event_inner
                        }
                    }
                }
                // Handle accepts.
                // Handle *reloads*
                /*
                _ = reload.recv() => {
                    info!("Initiating TLS reload");
                    continue
                }
                */
                accept_result = listener.accept() => {
                    match accept_result {
                        Ok((tcpstream, client_socket_addr)) => {
                            if let Some(clone_tls_acceptor) = tls_acceptor.clone() {
                                let clone_idms = idms.clone();
                                // We don't care about the join handle here - once a client connects
                                // it sticks to whatever ssl settings it had at launch.
                                tokio::spawn(
                                    handle_repl_conn(max_frame_bytes, tcpstream, client_socket_addr, clone_tls_acceptor, clone_idms, data_consumers.clone(), relay_receivers.clone(), oauth_relay.clone())
                                );
                            } else {
                                // TLS is not setup, generally due to no accepted/trusted client
                                // certs being present. Drop the connection.
                                warn!("Ignoring connection from {client_socket_addr} as replication is not configured correctly.");
                                warn!("This is because you have not configured this server with trusted partner certificates.");
                            }
                        }
                        Err(e) => {
                            error!("replication acceptor error, continuing -> {:?}", e);
                        }
                    }
                    continue 'event_inner
                }
            } // end select
              // Continue to poll/loop
        }
    }
    oauth_relay.withdraw().await;
    // Shutdown child tasks.
    info!("Stopping {} Replication Tasks ...", task_handles.len());
    debug_assert!(task_handles.len() >= task_tx.receiver_count());
    let _ = task_tx.send(ReplConsumerCtrl::Stop);
    for task_handle in task_handles.drain(..) {
        // Let each task join.
        let res: Result<(), _> = task_handle.await.map(|_| ());
        if res.is_err() {
            warn!("Failed to join replication task, continuing ...");
        }
    }

    info!("Stopped {}", super::TaskName::ReplicationSupervisor);
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    use crate::admin::{await_replication_refresh, AdminTaskResponse};
    use crypto_glue::traits::DecodePem;

    #[tokio::test]
    async fn timed_out_refresh_cannot_start_later() {
        let (accepted, pending) = oneshot::channel();
        let mut refresh = RefreshCoordination::new(accepted);
        assert!(matches!(
            await_replication_refresh(pending, Duration::ZERO).await,
            AdminTaskResponse::Error
        ));
        assert!(!refresh.can_attempt());
        assert!(!refresh.accept());
    }

    #[tokio::test]
    async fn accepted_refresh_reports_actual_outcome_after_start_timeout() {
        let (accepted, pending) = oneshot::channel();
        let mut refresh = RefreshCoordination::new(accepted);
        assert!(refresh.accept());
        let (response, ()) =
            tokio::join!(await_replication_refresh(pending, Duration::ZERO), async {
                sleep(Duration::from_millis(5)).await;
                refresh.finish();
            });
        assert!(matches!(response, AdminTaskResponse::Success));
    }

    #[tokio::test]
    async fn accepted_refresh_can_try_another_supplier() {
        let (accepted, pending) = oneshot::channel();
        let coordination = Arc::new(Mutex::new(RefreshCoordination::new(accepted)));
        let first = coordination.clone();
        assert!(first.lock().await.accept());
        drop(first);
        let mut second = coordination.lock().await;
        assert!(second.can_attempt());
        assert!(second.accept());
        second.finish();
        assert!(matches!(
            await_replication_refresh(pending, Duration::ZERO).await,
            AdminTaskResponse::Success
        ));
    }

    #[tokio::test]
    async fn accepted_refresh_reports_failure_if_no_supplier_finishes() {
        let (accepted, pending) = oneshot::channel();
        let mut refresh = RefreshCoordination::new(accepted);
        assert!(refresh.accept());
        drop(refresh);
        assert!(matches!(
            await_replication_refresh(pending, Duration::ZERO).await,
            AdminTaskResponse::Error
        ));
    }

    #[test]
    fn recovery_requires_one_way_pull_from_the_selected_supplier() {
        let supplier = Url::parse("repl://supplier.example.com").unwrap();
        let peer = Url::parse("repl://peer.example.com").unwrap();
        let certificate = Certificate::from_pem(include_bytes!(
            "../../../../pykanidm/tests/badssl_trusted_ca.pem"
        ))
        .unwrap();
        let pull = RepNodeConfig::Pull {
            supplier_cert: certificate.clone(),
            automatic_refresh: false,
        };

        let mut nodes = BTreeMap::new();
        assert!(!is_isolated_recovery_supplier(&nodes, &supplier));
        nodes.insert(
            supplier.clone(),
            RepNodeConfig::MutualPull {
                partner_cert: certificate.clone(),
                automatic_refresh: false,
            },
        );
        assert!(!is_isolated_recovery_supplier(&nodes, &supplier));
        nodes.insert(
            supplier.clone(),
            RepNodeConfig::AllowPull {
                consumer_cert: certificate,
            },
        );
        assert!(!is_isolated_recovery_supplier(&nodes, &supplier));
        nodes.insert(supplier.clone(), pull.clone());
        assert!(is_isolated_recovery_supplier(&nodes, &supplier));
        assert!(!is_isolated_recovery_supplier(&nodes, &peer));
        nodes.insert(peer, pull);
        assert!(!is_isolated_recovery_supplier(&nodes, &supplier));
    }

    #[tokio::test]
    async fn incremental_requested_before_refresh_is_discarded() {
        let settings = ConsumerConnSettings {
            max_frame_bytes: 0,
            task_poll_interval: Duration::ZERO,
            replica_connect_timeout: Duration::ZERO,
            generation: Arc::new(RwLock::new(0)),
        };
        let requested_generation = *settings.generation.read().await;
        assert!(settings
            .incremental_apply_guard(requested_generation)
            .await
            .is_some());
        *settings.generation.write().await += 1;
        assert!(settings
            .incremental_apply_guard(requested_generation)
            .await
            .is_none());
        assert!(settings
            .incremental_apply_guard(requested_generation + 1)
            .await
            .is_some());
    }
}
