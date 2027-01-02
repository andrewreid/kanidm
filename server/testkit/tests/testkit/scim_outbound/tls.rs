//! A test CA and the HTTPS listener that the provider fixture and the fault proxy share.

use http_body_util::{BodyExt, Full};
use hyper::{body::Bytes, server::conn::http1, service::service_fn, Request, Response};
use hyper_util::rt::TokioIo;
use rustls::{
    pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer},
    ServerConfig,
};
use std::{
    future::Future,
    net::{Ipv4Addr, Ipv6Addr},
    path::PathBuf,
    sync::Arc,
};
use tempfile::TempDir;
use tokio::{net::TcpListener, task::JoinHandle};
use tokio_rustls::TlsAcceptor;

/// A CA that exists for one test, and a certificate from it for `localhost`.
pub struct TestCa {
    /// This has `ca.pem`, `chain.pem` and `key.pem`.
    pub(super) dir: TempDir,
}

impl TestCa {
    pub fn certificate_path(&self) -> PathBuf {
        self.dir.path().join("ca.pem")
    }

    fn acceptor(&self) -> TlsAcceptor {
        let chain = CertificateDer::pem_file_iter(self.dir.path().join("chain.pem"))
            .expect("Failed to read chain")
            .collect::<Result<Vec<_>, _>>()
            .expect("Invalid chain");
        let key =
            PrivateKeyDer::from_pem_file(self.dir.path().join("key.pem")).expect("Invalid key");
        let config = ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .expect("Invalid protocol versions")
        .with_no_client_auth()
        .with_single_cert(chain, key)
        .expect("Invalid certificate");
        TlsAcceptor::from(Arc::new(config))
    }
}

/// A running HTTPS listener. It stops accepting connections when dropped.
pub struct Server {
    port: u16,
    accept_task: JoinHandle<()>,
}

impl Server {
    /// Serve HTTP/1.1 over TLS on an unused local port.
    ///
    /// `admit` runs for each TCP connection. Returning false closes it before the TLS handshake,
    /// so the client can prove that it never sent a request. When `handler` returns `None` the
    /// connection closes without a response.
    pub async fn start<A, H, F>(ca: &TestCa, admit: A, handler: H) -> Self
    where
        A: Fn() -> bool + Send + 'static,
        H: Fn(Request<Bytes>) -> F + Clone + Send + Sync + 'static,
        F: Future<Output = Option<Response<Bytes>>> + Send + 'static,
    {
        let acceptor = ca.acceptor();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("Failed to bind listener");
        let port = listener
            .local_addr()
            .expect("Listener has no address")
            .port();
        // Clients of `localhost` try `::1` first. If this port were free there, the system could also
        // use it for the client's end, and the client would then connect to itself. There may be no IPv6.
        let ipv6 = TcpListener::bind((Ipv6Addr::LOCALHOST, port)).await.ok();

        let accept_task = tokio::spawn(async move {
            while let Ok((stream, _)) = match &ipv6 {
                Some(ipv6) => tokio::select! {
                    accepted = listener.accept() => accepted,
                    accepted = ipv6.accept() => accepted,
                },
                None => listener.accept().await,
            } {
                if !admit() {
                    continue;
                }
                let acceptor = acceptor.clone();
                let handler = handler.clone();
                tokio::spawn(async move {
                    let Ok(stream) = acceptor.accept(stream).await else {
                        return;
                    };
                    let service = service_fn(move |request: Request<hyper::body::Incoming>| {
                        let handler = handler.clone();
                        async move {
                            let (parts, body) = request.into_parts();
                            let body = body
                                .collect()
                                .await
                                .map_err(std::io::Error::other)?
                                .to_bytes();
                            handler(Request::from_parts(parts, body))
                                .await
                                .map(|response| response.map(Full::new))
                                // An error makes hyper close the connection.
                                .ok_or_else(|| std::io::Error::other("Injected fault"))
                        }
                    });
                    // Failures here are either injected or visible to the client.
                    let _ = http1::Builder::new()
                        // Otherwise the proxy would replace a missing `Date` with its own.
                        .auto_date_header(false)
                        .serve_connection(TokioIo::new(stream), service)
                        .await;
                });
            }
        });

        Server { port, accept_task }
    }

    /// Close the listener, and wait until it no longer accepts connections.
    pub async fn stop(mut self) {
        self.accept_task.abort();
        let _ = (&mut self.accept_task).await;
    }

    /// The base URL of this listener with the given path.
    pub fn url(&self, path: &str) -> url::Url {
        format!("https://localhost:{}{path}", self.port)
            .parse()
            .expect("Invalid URL")
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}
