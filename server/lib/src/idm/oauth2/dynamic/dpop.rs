//! RFC 9449 token endpoint proofs for the gated public client profile.
//! This profile accepts only compact ES256 proofs with an embedded public P-256 key.
//! Verifying a proof alone neither authorises a grant nor prevents replay.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use compact_jwt::{JwsCompact, JwsEs256Verifier, JwsVerifier};
use crypto_glue::{s256::Sha256, traits::Digest};
use serde::{de::IgnoredAny, Deserialize};
use std::{collections::BTreeMap, time::Duration};
use url::Url;

const MAX_PROOF_BYTES: usize = 4096;
const MAX_JTI_BYTES: usize = 128;
const LIFETIME: Duration = Duration::from_secs(60);
const FUTURE_SKEW: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum InvalidProof {
    Invalid,
    Nonce,
}

pub(crate) struct VerifiedProof {
    pub(crate) jkt: [u8; 32],
    pub(crate) jti: String,
    pub(crate) nonce: Option<String>,
    /// Reserve (jkt, jti) on the deciding server until this exclusive deadline.
    pub(crate) expires_at: Duration,
}

/// RFC 7638 SHA-256 thumbprints and P-256 coordinates are exactly 32 bytes.
/// Require canonical unpadded base64url, including zero unused bits.
pub(crate) fn parse_jkt(encoded: &str) -> Result<[u8; 32], InvalidProof> {
    if encoded.len() != 43 {
        return Err(InvalidProof::Invalid);
    }
    URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| InvalidProof::Invalid)?
        .try_into()
        .map_err(|_| InvalidProof::Invalid)
}

// Preserve the names of extensions while ignoring their values. Even extensions
// must not shadow another member of the same JWK, JOSE header or claim set.
type Extensions = BTreeMap<String, IgnoredAny>;

// compact_jwt projects the embedded key onto public fields. Check the original
// header first to reject private material, duplicate names, alternate key
// sources, critical extensions and non-standard payload encodings.
#[derive(Deserialize)]
#[serde(tag = "typ")]
enum Header {
    #[serde(rename = "dpop+jwt")]
    Dpop {
        alg: String,
        jwk: PublicKey,
        #[serde(rename = "kid", default)]
        _kid: String,
        #[serde(flatten, with = "serde_with::rust::maps_duplicate_key_is_error")]
        extensions: Extensions,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kty")]
enum PublicKey {
    #[serde(rename = "EC")]
    Ec {
        crv: String,
        x: String,
        y: String,
        #[serde(default, with = "serde_with::rust::unwrap_or_skip")]
        alg: Option<String>,
        #[serde(rename = "use", default, with = "serde_with::rust::unwrap_or_skip")]
        usage: Option<String>,
        #[serde(default, with = "serde_with::rust::unwrap_or_skip")]
        key_ops: Option<Vec<String>>,
        #[serde(rename = "kid", default)]
        _kid: String,
        #[serde(flatten, with = "serde_with::rust::maps_duplicate_key_is_error")]
        extensions: Extensions,
    },
}

impl PublicKey {
    fn thumbprint(&self) -> Result<[u8; 32], InvalidProof> {
        let Self::Ec {
            crv,
            x,
            y,
            alg,
            usage,
            key_ops,
            extensions,
            ..
        } = self;
        if crv != "P-256"
            || alg.as_deref().is_some_and(|v| v != "ES256")
            || usage.as_deref().is_some_and(|v| v != "sig")
            // A WebCrypto public verification key may include ext and key_ops.
            // Require a single verify operation if the client restricts use.
            || key_ops.as_deref().is_some_and(|ops| ops != ["verify"])
            // Reject all IANA JOSE private key parameters, including ones from
            // other key types and null values. Never follow certificate URLs.
            || extensions.keys().any(|name| matches!(
                name.as_str(), "d" | "p" | "q" | "dp" | "dq" | "qi" | "oth" | "k" | "priv"
            ))
        {
            return Err(InvalidProof::Invalid);
        }
        parse_jkt(x)?;
        parse_jkt(y)?;
        // RFC 7638 requires just the four public EC members, in lexicographic order.
        let members = BTreeMap::from([
            ("crv", "P-256"),
            ("kty", "EC"),
            ("x", x.as_str()),
            ("y", y.as_str()),
        ]);
        let canonical = serde_json::to_vec(&members).map_err(|_| InvalidProof::Invalid)?;
        Ok(Sha256::digest(canonical).into())
    }
}

// RFC 7519 NumericDate allows fractions. Keep integer seconds exact, and
// check fractional input for range and sign before doing clock arithmetic.
#[derive(Deserialize)]
#[serde(try_from = "serde_json::Number")]
struct NumericDate(Duration);

impl TryFrom<serde_json::Number> for NumericDate {
    type Error = &'static str;

    fn try_from(number: serde_json::Number) -> Result<Self, Self::Error> {
        if let Some(seconds) = number.as_u64() {
            return Ok(Self(Duration::from_secs(seconds)));
        }
        number
            .as_f64()
            .and_then(|seconds| Duration::try_from_secs_f64(seconds).ok())
            .map(Self)
            .ok_or("invalid timestamp")
    }
}

#[derive(Deserialize)]
#[serde(tag = "htm")]
enum Claims {
    #[serde(rename = "POST")]
    Post {
        htu: String,
        iat: NumericDate,
        #[serde(default, with = "serde_with::rust::unwrap_or_skip")]
        exp: Option<NumericDate>,
        #[serde(default, with = "serde_with::rust::unwrap_or_skip")]
        nbf: Option<NumericDate>,
        jti: String,
        #[serde(default, with = "serde_with::rust::unwrap_or_skip")]
        nonce: Option<String>,
        // The token endpoint takes no access token, so ath has no role here.
        #[serde(flatten, with = "serde_with::rust::maps_duplicate_key_is_error")]
        _extensions: Extensions,
    },
}

/// Supply all DPoP field values and the configured, public token endpoint.
/// A nonce challenge is distinct from a malformed proof only after signature,
/// method, URI and freshness checks. Neither error permits bearer fallback.
pub(crate) fn verify(
    proofs: &[&str],
    endpoint: &Url,
    ct: Duration,
    expected_nonce: Option<&str>,
) -> Result<VerifiedProof, InvalidProof> {
    let proof = verify_without_nonce(proofs, endpoint, ct)?;
    if expected_nonce == Some("") || proof.nonce.as_deref() != expected_nonce {
        return Err(InvalidProof::Nonce);
    }
    Ok(proof)
}

/// Verify every proof property except equality with a deciding process nonce.
/// The authenticated nonce is routing evidence only, never token authority.
pub(crate) fn verify_without_nonce(
    proofs: &[&str],
    endpoint: &Url,
    ct: Duration,
) -> Result<VerifiedProof, InvalidProof> {
    use InvalidProof::Invalid;
    let [proof] = proofs else {
        return Err(Invalid);
    };
    if proof.len() > MAX_PROOF_BYTES {
        return Err(Invalid);
    }
    let (protected, _) = proof.split_once('.').ok_or(Invalid)?;
    let raw = URL_SAFE_NO_PAD.decode(protected).map_err(|_| Invalid)?;
    let Header::Dpop {
        alg,
        jwk,
        extensions,
        ..
    } = serde_json::from_slice(&raw).map_err(|_| Invalid)?;
    if alg != "ES256"
        || extensions.keys().any(|name| {
            matches!(
                name.as_str(),
                "crit" | "b64" | "jku" | "x5u" | "x5c" | "x5t" | "x5t#S256"
            )
        })
    {
        return Err(Invalid);
    }
    let jkt = jwk.thumbprint()?;
    let jws: JwsCompact = proof.parse().map_err(|_| Invalid)?;
    let verifier =
        JwsEs256Verifier::try_from(jws.get_jwk_pubkey().ok_or(Invalid)?).map_err(|_| Invalid)?;
    let verified = verifier.verify(&jws).map_err(|_| Invalid)?;
    let Claims::Post {
        htu,
        iat: NumericDate(issued_at),
        exp,
        nbf,
        jti,
        nonce,
        ..
    } = verified.from_json().map_err(|_| Invalid)?;

    // RFC 9449 §4.2 excludes query and fragment from the claim itself.
    // Ignore them on the public request target (§4.3 step 9). This experiment
    // requires the advertised spelling instead of normalising client input
    // with a browser URL parser that could silently repair malformed URIs.
    if endpoint.scheme() != "https"
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.as_str().split(['?', '#']).next() != Some(htu.as_str())
        || jti.is_empty()
        || jti.len() > MAX_JTI_BYTES
        || !jti.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(Invalid);
    }
    let expires_at = issued_at.checked_add(LIFETIME).ok_or(Invalid)?;
    if issued_at > ct.saturating_add(FUTURE_SKEW)
        || ct >= expires_at
        || exp.is_some_and(|exp| ct >= exp.0)
        || nbf.is_some_and(|nbf| ct.saturating_add(FUTURE_SKEW) < nbf.0)
    {
        return Err(Invalid);
    }
    Ok(VerifiedProof {
        nonce,
        jkt,
        jti,
        expires_at,
    })
}

#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::TestKey;
