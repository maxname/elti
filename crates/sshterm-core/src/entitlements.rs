//! Verifies Elti's account-bound offline entitlement document. Remote actions
//! still require the account service's current grants.
use data_encoding::BASE64URL_NOPAD;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::error::{Error, Result};

const DAY: u64 = 86_400;
const CLOCK_TOLERANCE: u64 = 120;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Capability {
    Sync,
    Team,
    AiProxy,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Header {
    alg: String,
    typ: String,
    kid: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    scope_id: String,
    capability: Capability,
    paid_through: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Claims {
    iss: String,
    aud: String,
    sub: String,
    iat: u64,
    nbf: u64,
    refresh_after: u64,
    exp: u64,
    v: u32,
    grants: Vec<Grant>,
}

pub struct Pin<'a> {
    pub id: &'a str,
    pub key: [u8; 32],
}

pub struct Verifier<'a> {
    pub issuer: &'a str,
    pub audience: &'a str,
    pub keys: &'a [Pin<'a>],
}

pub struct License {
    claims: Claims,
    checked_at: u64,
}

impl License {
    pub fn refresh_due(&self) -> bool {
        self.checked_at >= self.claims.refresh_after
    }

    pub fn capabilities(&self) -> Vec<Capability> {
        let mut result = Vec::new();
        for grant in &self.claims.grants {
            if grant.paid_through > self.checked_at && !result.contains(&grant.capability) {
                result.push(grant.capability);
            }
        }
        result
    }

    pub fn permits(&self, scope_id: &str, capability: Capability) -> bool {
        self.claims.grants.iter().any(|grant| {
            grant.scope_id == scope_id
                && grant.capability == capability
                && grant.paid_through > self.checked_at
        })
    }

    pub fn checked_at(&self) -> u64 {
        self.checked_at
    }
}

fn invalid() -> Error {
    Error::coded(
        "accountLicenseInvalid",
        "Elti could not verify the account license.",
        [],
    )
}

fn json<T: DeserializeOwned>(input: &str) -> Result<T> {
    let decoded = BASE64URL_NOPAD
        .decode(input.as_bytes())
        .map_err(|_| invalid())?;
    serde_json::from_slice(&decoded).map_err(|_| invalid())
}

fn opaque_id(value: &str) -> bool {
    (16..=128).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

impl Verifier<'_> {
    pub fn verify_fresh(&self, token: &str, account: &str, now: u64) -> Result<License> {
        let license = self.verify(token, account, now, 0)?;
        if now.saturating_sub(license.claims.iat) > 300 {
            return Err(invalid());
        }
        Ok(license)
    }

    pub fn verify(
        &self,
        token: &str,
        account: &str,
        now: u64,
        trusted_time: u64,
    ) -> Result<License> {
        if now.saturating_add(CLOCK_TOLERANCE) < trusted_time {
            return Err(Error::coded(
                "accountClock",
                "The clock moved backwards. Adjust the device clock and refresh online.",
                [],
            ));
        }
        if token.len() > 24 * 1024 {
            return Err(invalid());
        }
        let (signed, sign) = token.rsplit_once('.').ok_or_else(invalid)?;
        let (header, payload) = signed.split_once('.').ok_or_else(invalid)?;
        let header: Header = json(header)?;
        if header.alg != "Ed25519" || header.typ != "elti-entitlements+jwt" {
            return Err(invalid());
        }
        let pin = self
            .keys
            .iter()
            .find(|pin| pin.id == header.kid)
            .ok_or_else(invalid)?;
        let key = VerifyingKey::from_bytes(&pin.key).map_err(|_| invalid())?;
        let sign = BASE64URL_NOPAD
            .decode(sign.as_bytes())
            .map_err(|_| invalid())?;
        let sign = Signature::try_from(sign.as_slice()).map_err(|_| invalid())?;
        key.verify_strict(signed.as_bytes(), &sign)
            .map_err(|_| invalid())?;

        let claims: Claims = json(payload)?;
        let checked_at = now.max(trusted_time);
        if claims.v != 1
            || claims.iss != self.issuer
            || claims.aud != self.audience
            || claims.sub != account
            || !opaque_id(account)
            || claims.iat > claims.nbf
            || claims.nbf > checked_at.saturating_add(CLOCK_TOLERANCE)
            || claims.exp <= checked_at
            || claims.refresh_after < claims.nbf
            || claims.refresh_after > claims.iat.saturating_add(DAY)
            || claims.exp < claims.refresh_after
            || claims.exp > claims.iat.saturating_add(7 * DAY)
            || claims.grants.len() > 128
            || claims
                .grants
                .iter()
                .any(|grant| !opaque_id(&grant.scope_id) || grant.paid_through <= claims.iat)
        {
            return Err(invalid());
        }
        Ok(License {
            checked_at: checked_at.max(claims.iat),
            claims,
        })
    }
}

#[cfg(test)]
mod tests {
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::{Value, json};

    use super::*;

    const ACCOUNT: &str = "account-867530900";
    const SCOPE: &str = "workspace-8675309";
    const NOW: u64 = 2_000_000_000;

    fn proof() -> Value {
        json!({
            "iss": "https://api-staging.elti.sh", "aud": "elti-sandbox", "sub": ACCOUNT,
            "iat": NOW, "nbf": NOW, "refresh_after": NOW + DAY, "exp": NOW + 7 * DAY, "v": 1,
            "grants": [{ "scope_id": SCOPE, "capability": "sync", "paid_through": NOW + 3 * DAY }],
        })
    }

    fn header() -> Value {
        json!({ "alg": "Ed25519", "typ": "elti-entitlements+jwt", "kid": "test-key" })
    }

    fn key() -> SigningKey {
        SigningKey::from_bytes(&[11; 32])
    }

    fn sign(claims: Value, header: Value, key: &SigningKey) -> String {
        let encode = |value: Value| BASE64URL_NOPAD.encode(&serde_json::to_vec(&value).unwrap());
        let signed = format!("{}.{}", encode(header), encode(claims));
        let signature = key.sign(signed.as_bytes());
        format!("{signed}.{}", BASE64URL_NOPAD.encode(&signature.to_bytes()))
    }

    fn verifier<'a>(pins: &'a [Pin<'a>]) -> Verifier<'a> {
        Verifier {
            issuer: "https://api-staging.elti.sh",
            audience: "elti-sandbox",
            keys: pins,
        }
    }

    fn pin() -> Pin<'static> {
        Pin {
            id: "test-key",
            key: key().verifying_key().to_bytes(),
        }
    }

    #[test]
    fn refresh_grace_and_paid_through_have_separate_boundaries() {
        let pins = [pin()];
        let verifier = verifier(&pins);
        let token = sign(proof(), header(), &key());
        assert!(
            !verifier
                .verify(&token, ACCOUNT, NOW + DAY - 1, NOW)
                .unwrap()
                .refresh_due()
        );
        let grace = verifier.verify(&token, ACCOUNT, NOW + DAY, NOW).unwrap();
        assert!(grace.refresh_due());
        assert!(grace.permits(SCOPE, Capability::Sync));
        assert!(!grace.permits("another-workspace", Capability::Sync));
        assert!(
            !verifier
                .verify(&token, ACCOUNT, NOW + 3 * DAY, NOW)
                .unwrap()
                .permits(SCOPE, Capability::Sync)
        );
        assert!(
            verifier
                .verify(&token, ACCOUNT, NOW + 7 * DAY, NOW)
                .is_err()
        );
    }

    #[test]
    fn rejects_other_accounts_rollback_and_unpinned_signatures() {
        let pins = [pin()];
        let verifier = verifier(&pins);
        let token = sign(proof(), header(), &key());
        assert!(
            verifier
                .verify(&token, "account-987654321", NOW, NOW)
                .is_err()
        );
        assert!(verifier.verify(&token, ACCOUNT, NOW, NOW + 121).is_err());
        assert_eq!(
            verifier
                .verify(&token, ACCOUNT, NOW, NOW + 120)
                .unwrap()
                .checked_at(),
            NOW + 120
        );
        let wrong_key = SigningKey::from_bytes(&[12; 32]);
        assert!(
            verifier
                .verify(&sign(proof(), header(), &wrong_key), ACCOUNT, NOW, NOW)
                .is_err()
        );
        let mut unknown = header();
        unknown["kid"] = json!("other-key");
        assert!(
            verifier
                .verify(&sign(proof(), unknown, &key()), ACCOUNT, NOW, NOW)
                .is_err()
        );
    }

    #[test]
    fn rejects_wrong_environment_algorithm_and_invalid_claim_bounds() {
        let pins = [pin()];
        let verifier = verifier(&pins);
        for (field, value) in [
            ("aud", json!("elti")),
            ("iss", json!("https://example.test")),
            ("v", json!(2)),
            ("exp", json!(NOW + 8 * DAY)),
            ("nbf", json!(NOW + 121)),
        ] {
            let mut claims = proof();
            claims[field] = value;
            assert!(
                verifier
                    .verify(&sign(claims, header(), &key()), ACCOUNT, NOW, NOW)
                    .is_err(),
                "{field}"
            );
        }
        let mut wrong = header();
        wrong["alg"] = json!("none");
        assert!(
            verifier
                .verify(&sign(proof(), wrong, &key()), ACCOUNT, NOW, NOW)
                .is_err()
        );
    }
}
