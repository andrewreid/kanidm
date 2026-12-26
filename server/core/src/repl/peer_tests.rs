//! Exercise the owning supplier path over real loopback mTLS, with disposable
//! replication certificates produced by the existing supplier implementation.
use super::*;
use kanidmd_lib::{
    repl::proto::ReplRuvRange,
    testkit::{setup_idm_test, TestConfiguration},
};

const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const WAIT: Duration = Duration::from_secs(10);

struct Credentials {
    key: PrivateKeyDer<'static>,
    cert: CertificateDer<'static>,
}

async fn credentials(idms: &IdmServer) -> Credentials {
    let mut txn = idms.proxy_write(duration_from_epoch_now()).await.unwrap();
    txn.qs_write
        .supplier_renew_key_cert("idm.example.com")
        .unwrap();
    let (key, cert) = txn
        .qs_write
        .supplier_get_key_cert("idm.example.com")
        .unwrap();
    txn.commit().unwrap();
    Credentials {
        key: PrivateKeyDer::try_from(key.as_bytes().to_vec()).unwrap(),
        cert: CertificateDer::from(cert.to_der().unwrap()),
    }
}

fn acceptor(server: &Credentials, trusted: &[CertificateDer<'static>]) -> TlsAcceptor {
    let provider: Arc<_> = rustls::crypto::aws_lc_rs::default_provider().into();
    let mut roots = RootCertStore::empty();
    for cert in trusted {
        roots.add(cert.clone()).unwrap();
    }
    let verifier = WebPkiClientVerifier::builder_with_provider(roots.into(), provider.clone())
        .build()
        .unwrap();
    TlsAcceptor::from(Arc::new(
        ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_client_cert_verifier(verifier)
            .with_single_cert(vec![server.cert.clone()], server.key.clone_key())
            .unwrap(),
    ))
}

fn connector(server: &Credentials, client: &Credentials) -> TlsConnector {
    let mut roots = RootCertStore::empty();
    roots.add(server.cert.clone()).unwrap();
    TlsConnector::from(Arc::new(
        ClientConfig::builder_with_provider(rustls::crypto::aws_lc_rs::default_provider().into())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_client_auth_cert(vec![client.cert.clone()], client.key.clone_key())
            .unwrap(),
    ))
}

async fn connect(
    idms: Arc<IdmServer>,
    server: &Credentials,
    client: &Credentials,
    trusted: &[CertificateDer<'static>],
    data_consumers: Arc<[CertificateDer<'static>]>,
) -> (
    Framed<TlsStream<TcpStream>, codec::ConsumerCodec>,
    JoinHandle<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let tls_acceptor = acceptor(server, trusted);
    let task = tokio::spawn(async move {
        let (stream, addr) = timeout(WAIT, listener.accept()).await.unwrap().unwrap();
        handle_repl_conn(
            MAX_FRAME_BYTES,
            stream,
            addr,
            tls_acceptor,
            idms,
            data_consumers,
            Arc::from([]),
            Arc::default(),
        )
        .await;
    });
    let stream = TcpStream::connect(addr).await.unwrap();
    let tls = timeout(
        WAIT,
        connector(server, client).connect(ServerName::try_from("idm.example.com").unwrap(), stream),
    )
    .await
    .unwrap()
    .unwrap();
    (
        Framed::new(tls, codec::ConsumerCodec::new(MAX_FRAME_BYTES)),
        task,
    )
}

#[tokio::test]
async fn configured_leaf_preserves_ping_refresh_and_incremental_dispatch() {
    let (idms, _, _) = setup_idm_test(TestConfiguration::default()).await;
    let idms = Arc::new(idms);
    let server = credentials(&idms).await;
    let client = credentials(&idms).await;
    let domain_uuid = idms.proxy_read().await.unwrap().qs_read.get_domain_uuid();
    let (mut conn, task) = connect(
        idms,
        &server,
        &client,
        std::slice::from_ref(&client.cert),
        vec![client.cert.clone()].into(),
    )
    .await;
    conn.send(ConsumerRequest::Ping).await.unwrap();
    assert!(matches!(
        timeout(WAIT, conn.next()).await.unwrap(),
        Some(Ok(SupplierResponse::Pong))
    ));
    conn.send(ConsumerRequest::Incremental(ReplRuvRange::V1 {
        domain_uuid,
        ranges: BTreeMap::new(),
    }))
    .await
    .unwrap();
    // This proves passage through the incremental read gate. The supplier may
    // request a refresh instead of returning a batch for these empty ranges.
    assert!(matches!(
        timeout(WAIT, conn.next()).await.unwrap(),
        Some(Ok(SupplierResponse::Incremental(_)))
    ));
    conn.send(ConsumerRequest::Refresh).await.unwrap();
    assert!(matches!(
        timeout(WAIT, conn.next()).await.unwrap(),
        Some(Ok(SupplierResponse::Refresh(_)))
    ));
    drop(conn);
    timeout(WAIT, task).await.unwrap().unwrap();
}

#[tokio::test]
async fn tls_trust_without_exact_data_pin_cannot_read_entries() {
    let (idms, _, _) = setup_idm_test(TestConfiguration::default()).await;
    let idms = Arc::new(idms);
    let server = credentials(&idms).await;
    let consumer = credentials(&idms).await;
    let other = credentials(&idms).await;
    // Renewal retains the same server UUID/subject. Neither that identity nor
    // membership in the TLS trust store may substitute for the configured leaf.
    assert_ne!(consumer.cert, other.cert);
    for request in [
        ConsumerRequest::Refresh,
        ConsumerRequest::Incremental(ReplRuvRange::V1 {
            domain_uuid: Uuid::nil(),
            ranges: BTreeMap::new(),
        }),
    ] {
        let (mut conn, task) = connect(
            idms.clone(),
            &server,
            &other,
            &[consumer.cert.clone(), other.cert.clone()],
            vec![consumer.cert.clone()].into(),
        )
        .await;
        // Prove TLS authentication and application framing succeeded first.
        conn.send(ConsumerRequest::Ping).await.unwrap();
        assert!(matches!(
            timeout(WAIT, conn.next()).await.unwrap(),
            Some(Ok(SupplierResponse::Pong))
        ));
        conn.send(request).await.unwrap();
        assert!(!matches!(
            timeout(WAIT, conn.next()).await.unwrap(),
            Some(Ok(_))
        ));
        timeout(WAIT, task).await.unwrap().unwrap();
    }
}

#[tokio::test]
async fn unknown_certificate_is_refused_by_mtls() {
    let (idms, _, _) = setup_idm_test(TestConfiguration::default()).await;
    let idms = Arc::new(idms);
    let server = credentials(&idms).await;
    let consumer = credentials(&idms).await;
    let unknown = credentials(&idms).await;
    let (mut conn, task) = connect(
        idms,
        &server,
        &unknown,
        std::slice::from_ref(&consumer.cert),
        vec![consumer.cert.clone()].into(),
    )
    .await;
    // TLS 1.3 may report the server's rejection on the first application read.
    let _ = conn.send(ConsumerRequest::Ping).await;
    assert!(!matches!(
        timeout(WAIT, conn.next()).await.unwrap(),
        Some(Ok(_))
    ));
    timeout(WAIT, task).await.unwrap().unwrap();
}
