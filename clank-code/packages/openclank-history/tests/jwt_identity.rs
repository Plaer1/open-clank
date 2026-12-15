use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use lore_credential::{insecure_decode_token, unsigned_identity_token, user_info_from_token};
use serde_json::{Value, json};

fn token_with_claims(claims: &Value) -> String {
    let header = URL_SAFE_NO_PAD.encode(br#"{"typ":"JWT","alg":"HS256"}"#);
    let contents = URL_SAFE_NO_PAD.encode(claims.to_string());
    format!("{header}.{contents}.unverified")
}

#[test]
fn unsigned_name_remains_readable_as_display_information() {
    let token = unsigned_identity_token("local-user").unwrap();
    let decoded = insecure_decode_token(&token).unwrap();
    assert_eq!(decoded.claims.issuer, "lore-unsigned-identity");
    let identity = user_info_from_token(token.clone()).unwrap();
    assert_eq!(identity.id, "local-user");
    assert_eq!(identity.name, "local-user");
    assert_eq!(identity.preferred_username, "local-user");

    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_audience(&["lore-unsigned-identity"]);
    let auth_key = DecodingKey::from_secret(b"distinct-authentication-fixture-key").unwrap();
    let error = jsonwebtoken::decode::<Value>(&token, &auth_key, &validation).unwrap_err();
    assert!(matches!(
        error.kind(),
        jsonwebtoken::errors::ErrorKind::InvalidSignature
    ));
}

#[test]
fn malformed_claims_do_not_fall_back_or_overflow() {
    let mut claims = json!({"iss": "issuer", "sub": "subject", "aud": "client", "exp": 7});
    let user = user_info_from_token(token_with_claims(&claims)).unwrap();
    assert_eq!((user.id.as_str(), user.expires), ("subject", 7000));

    claims["https://lore.org/claims/identity"] = json!("alias");
    let user = user_info_from_token(token_with_claims(&claims)).unwrap();
    assert_eq!(user.id, "alias");
    for identity in [Value::Null, json!(7), json!("")] {
        claims["identity"] = identity;
        assert!(user_info_from_token(token_with_claims(&claims)).is_none());
    }

    claims["identity"] = json!("explicit");
    claims["exp"] = json!(u64::MAX);
    assert!(insecure_decode_token(&token_with_claims(&claims)).is_err());
    claims.as_object_mut().unwrap().remove("exp");
    assert!(insecure_decode_token(&token_with_claims(&claims)).is_err());
    assert!(insecure_decode_token("not-a-jwt").is_err());
}
