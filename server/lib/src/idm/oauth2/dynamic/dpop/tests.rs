use super::{
    parse_jkt, verify, InvalidProof, FUTURE_SKEW, LIFETIME, MAX_JTI_BYTES, MAX_PROOF_BYTES,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde_json::{json, Value};
use std::time::Duration;
use url::Url;

const NOW: Duration = Duration::from_secs(1_800_000_000);
const ENDPOINT: &str = "https://idm.example.com/oauth2/token";
const JTI: &str = "9c4aa7cd-32bf-40e3-9480-2b84ff5f8297";

pub(crate) use super::super::fixtures::TestKey;

fn endpoint() -> Url {
    Url::parse(ENDPOINT).unwrap()
}

fn claims() -> Value {
    json!({"htm": "POST", "htu": ENDPOINT, "iat": NOW.as_secs(), "jti": JTI})
}

fn invalid(proof: &str) {
    assert!(matches!(
        verify(&[proof], &endpoint(), NOW, None),
        Err(InvalidProof::Invalid)
    ));
}

#[test]
fn verified_key_and_identifier() {
    let key = super::TestKey::new();
    let proof = key.proof(&endpoint(), NOW, JTI, None);
    let verified = verify(&[&proof], &endpoint(), NOW, None).unwrap();
    assert_eq!(verified.jkt, key.jkt());
    assert_eq!(verified.jti, JTI);
    assert_eq!(verified.expires_at, NOW + LIFETIME);
    let mut header = key.header();
    header["kid"] = json!("ignored");
    header["jwk"]["kid"] = json!("other");
    header["jwk"]["use"] = json!("sig");
    header["jwk"]["alg"] = json!("ES256");
    let proof = key.sign(&header.to_string(), &claims().to_string());
    assert_eq!(
        verify(&[&proof], &endpoint(), NOW, None).unwrap().jkt,
        key.jkt()
    );
    let other = TestKey::new();
    let proof = other.proof(&endpoint(), NOW, JTI, None);
    assert_ne!(
        verify(&[&proof], &endpoint(), NOW, None).unwrap().jkt,
        key.jkt()
    );
}

#[test]
fn ec_thumbprint_matches_independent_digest() {
    // Synthetic Node.js P-256 public key. Reference digest computed with
    // node:crypto over JSON.stringify({crv, kty, x, y}) in that exact order.
    let jwk: super::PublicKey = serde_json::from_value(json!({
        "kty": "EC",
        "x": "K4MbcsJxdOZWdqb6WDFClc6tIuA8OIlB1lzAmlZHefc",
        "y": "z1Jmnv8NuU2FJe7fcF78addRzxoQ5r4IZISug_z3E84",
        "crv": "P-256",
        "kid": "excluded",
        "alg": "ES256",
    }))
    .unwrap();
    assert_eq!(
        URL_SAFE_NO_PAD.encode(jwk.thumbprint().unwrap()),
        "3L8HJzU67SPDj0PRuKNYL3sGLr_adLtd8coYkCrZQTY"
    );
}

#[test]
fn canonical_thumbprints_only() {
    let encoded = URL_SAFE_NO_PAD.encode([0; 32]);
    assert_eq!(parse_jkt(&encoded).unwrap(), [0; 32]);
    for malformed in [
        String::new(),
        format!("{encoded}="),
        format!("{}B", "A".repeat(42)),
        format!("{}+", "A".repeat(42)),
        URL_SAFE_NO_PAD.encode([0; 31]),
        URL_SAFE_NO_PAD.encode([0; 33]),
    ] {
        assert!(parse_jkt(&malformed).is_err());
    }
}

#[test]
fn one_bounded_signed_proof() {
    let key = TestKey::new();
    let proof = key.proof(&endpoint(), NOW, JTI, None);
    assert!(verify(&[], &endpoint(), NOW, None).is_err());
    assert!(verify(&[&proof, &proof], &endpoint(), NOW, None).is_err());
    invalid(&format!("{proof}, {proof}"));
    invalid(&format!("{proof}."));
    invalid(&format!("{proof}="));
    let (message, _) = proof.rsplit_once('.').unwrap();
    invalid(message);
    invalid(&format!("{message}."));
    let mut header = key.header();
    header["kid"] = json!("a".repeat(MAX_PROOF_BYTES));
    invalid(&key.sign(&header.to_string(), &claims().to_string()));
    invalid(&TestKey::new().sign(&key.header().to_string(), &claims().to_string()));
}

#[test]
fn protected_header_is_strictly_public_es256() {
    let key = TestKey::new();
    let claims = claims().to_string();
    for (name, value) in [
        ("alg", json!("none")),
        ("alg", json!("HS256")),
        ("alg", json!("RS256")),
        ("typ", json!("JWT")),
        ("jwk", Value::Null),
        ("crit", json!([])),
        ("crit", json!(["unsupported"])),
        ("crit", Value::Null),
        ("b64", json!(false)),
        ("jku", json!("https://keys.example.com")),
    ] {
        let mut header = key.header();
        header[name] = value;
        invalid(&key.sign(&header.to_string(), &claims));
    }
    for (name, value) in [
        ("d", json!("private")),
        ("d", Value::Null),
        ("k", json!("symmetric")),
        ("alg", json!("HS256")),
        ("use", json!("enc")),
        ("key_ops", json!(["verify", "verify"])),
        ("key_ops", json!(["sign"])),
        ("key_ops", json!(["verify", "encrypt"])),
        ("key_ops", Value::Null),
        ("crv", json!("P-384")),
        ("kty", json!("oct")),
        ("x", json!("short")),
        ("y", json!(URL_SAFE_NO_PAD.encode([0; 32]))),
    ] {
        let mut header = key.header();
        header["jwk"][name] = value;
        invalid(&key.sign(&header.to_string(), &claims));
    }
    let header = key.header().to_string();
    invalid(&key.sign(&header.replacen('{', r#"{"alg":"ES256","#, 1), &claims));
    invalid(&key.sign(
        &header.replace(r#""kty":"#, r#""crv":"P-256","kty":"#),
        &claims,
    ));
}

#[test]
fn post_to_exact_public_token_endpoint_only() {
    let key = TestKey::new();
    let header = key.header().to_string();
    for name in ["htm", "htu", "iat", "jti"] {
        let mut missing = claims();
        missing.as_object_mut().unwrap().remove(name);
        invalid(&key.sign(&header, &missing.to_string()));
    }
    for (name, value) in [
        ("htm", json!("GET")),
        ("htm", json!("post")),
        ("htu", json!("https://other.example.com/oauth2/token")),
        ("htu", json!("https://idm.example.com/oauth2/token/")),
        ("htu", json!("https://idm.example.com/../oauth2/token")),
        ("htu", json!(format!("{ENDPOINT}?client_id=a"))),
        ("htu", json!(format!("{ENDPOINT}#fragment"))),
        ("jti", json!("")),
        ("jti", json!(" ")),
        ("jti", json!("a".repeat(MAX_JTI_BYTES + 1))),
        ("iat", json!(-1)),
        ("iat", json!(u64::MAX)),
        ("iat", json!("1800000000")),
        ("nonce", Value::Null),
        ("exp", json!(NOW.as_secs())),
        ("nbf", json!((NOW + FUTURE_SKEW).as_secs_f64() + 0.5)),
        ("iat", json!(-0.25)),
        ("iat", json!(1e100)),
    ] {
        let mut modified = claims();
        modified[name] = value;
        invalid(&key.sign(&header, &modified.to_string()));
    }
    let duplicate = claims().to_string().replacen('{', r#"{"jti":"second","#, 1);
    invalid(&key.sign(&header, &duplicate));
    let insecure = Url::parse("http://idm.example.com/oauth2/token").unwrap();
    let proof = key.proof(&insecure, NOW, JTI, None);
    assert!(verify(&[&proof], &insecure, NOW, None).is_err());
}

#[test]
fn acceptance_window_includes_future_skew() {
    let key = TestKey::new();
    let issued = NOW + FUTURE_SKEW;
    let proof = key.proof(&endpoint(), issued, JTI, None);
    let verify_at = |time| verify(&[&proof], &endpoint(), time, None);
    let tick = Duration::from_nanos(1);
    assert!(verify_at(NOW - tick).is_err());
    assert_eq!(verify_at(NOW).unwrap().expires_at, issued + LIFETIME);
    assert!(verify_at(issued + LIFETIME - tick).is_ok());
    assert!(verify_at(issued + LIFETIME).is_err());
}

#[test]
fn not_before_includes_future_skew() {
    let key = TestKey::new();
    let tick = Duration::from_nanos(1);
    for not_before in [
        NOW + FUTURE_SKEW,
        NOW + FUTURE_SKEW + Duration::from_millis(250),
    ] {
        let mut payload = claims();
        payload["nbf"] = json!(not_before.as_secs_f64());
        let proof = key.sign(&key.header().to_string(), &payload.to_string());
        let verify_at = |time| verify(&[&proof], &endpoint(), time, None);
        let earliest = not_before - FUTURE_SKEW;
        assert!(matches!(
            verify_at(earliest - tick),
            Err(InvalidProof::Invalid)
        ));
        assert_eq!(verify_at(earliest).unwrap().expires_at, NOW + LIFETIME);
        assert!(verify_at(earliest + tick).is_ok());
    }
}

#[test]
fn nonce_is_required_exactly_when_challenged() {
    let key = TestKey::new();
    let with = key.proof(&endpoint(), NOW, JTI, Some("challenge"));
    let without = key.proof(&endpoint(), NOW, JTI, None);
    let check = |proof: &str, nonce| verify(&[proof], &endpoint(), NOW, nonce);
    assert!(check(&with, Some("challenge")).is_ok());
    assert!(check(&without, None).is_ok());
    for (proof, nonce) in [
        (&without, Some("challenge")),
        (&with, Some("other")),
        (&with, None),
    ] {
        assert!(matches!(check(proof, nonce), Err(InvalidProof::Nonce)));
    }
    let stale = key.proof(&endpoint(), NOW - LIFETIME, JTI, None);
    assert!(matches!(
        check(&stale, Some("challenge")),
        Err(InvalidProof::Invalid)
    ));
}

#[test]
fn noncritical_extensions_and_webcrypto_jwk_keep_the_binding() {
    let key = TestKey::new();
    let mut header = key.header();
    header["jwk"]["ext"] = json!(true);
    header["jwk"]["key_ops"] = json!(["verify"]);
    header["jwk"]["appMetadata"] = json!({"label": "test"});
    header["example"] = json!(["noncritical"]);
    let mut payload = claims();
    payload["custom"] = json!({"v": 1});
    payload["ath"] = json!("not-used-for-token-exchange");
    payload["nbf"] = json!(NOW.as_secs());
    payload["exp"] = json!(NOW.as_secs_f64() + 0.5);
    let proof = key.sign(&header.to_string(), &payload.to_string());
    let verified = verify(&[&proof], &endpoint(), NOW, None).unwrap();
    assert_eq!(verified.jkt, key.jkt());
    assert_eq!(verified.expires_at, NOW + LIFETIME);
    assert!(verify(
        &[&proof],
        &endpoint(),
        NOW + Duration::from_millis(500),
        None
    )
    .is_err());
    let duplicate = payload
        .to_string()
        .replacen('{', r#"{"custom":"second","#, 1);
    invalid(&key.sign(&header.to_string(), &duplicate));
    let duplicate = header
        .to_string()
        .replace(r#""ext":true"#, r#""ext":false,"ext":true"#);
    invalid(&key.sign(&duplicate, &payload.to_string()));
    for private in ["d", "p", "q", "dp", "dq", "qi", "oth", "k", "priv"] {
        let mut private_header = header.clone();
        private_header["jwk"][private] = Value::Null;
        invalid(&key.sign(&private_header.to_string(), &payload.to_string()));
    }
}

#[test]
fn fractional_issuance_keeps_both_boundaries() {
    let key = TestKey::new();
    let mut payload = claims();
    payload["iat"] = json!(NOW.as_secs_f64() + 0.25);
    let proof = key.sign(&key.header().to_string(), &payload.to_string());
    let verify_at = |time| verify(&[&proof], &endpoint(), time, None);
    let issued = NOW + Duration::from_millis(250);
    let tick = Duration::from_nanos(1);
    assert!(verify_at(issued - FUTURE_SKEW - tick).is_err());
    assert_eq!(
        verify_at(issued - FUTURE_SKEW).unwrap().expires_at,
        issued + LIFETIME
    );
    assert!(verify_at(issued + LIFETIME - tick).is_ok());
    assert!(verify_at(issued + LIFETIME).is_err());
}

#[test]
fn only_the_request_target_can_carry_query_or_fragment() {
    let key = TestKey::new();
    let proof = key.proof(&endpoint(), NOW, JTI, None);
    for suffix in ["?query=1", "#fragment", "?query=1#fragment"] {
        let target = Url::parse(&format!("{ENDPOINT}{suffix}")).unwrap();
        assert!(verify(&[&proof], &target, NOW, None).is_ok());
        let wrong_claim = key.proof(&target, NOW, JTI, None);
        assert!(verify(&[&wrong_claim], &target, NOW, None).is_err());
    }
}
