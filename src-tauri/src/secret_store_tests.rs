use crate::app_state::AppState;
use crate::local_data_service::LocalDataService;
use crate::secret_store::{
    validate_multica_pat, validate_secret_key, InMemorySecretStore, KeyringSecretStore,
    SecretStore, SecretStoreError,
};

#[test]
fn in_memory_secret_store_sets_reads_overwrites_and_deletes() {
    let store = InMemorySecretStore::new();
    let key = "multica:source-1";

    assert_eq!(store.get_secret(key).expect("initial get"), None);

    store
        .set_secret(key, "mul_first_token")
        .expect("set initial");
    assert_eq!(
        store.get_secret(key).expect("readback"),
        Some("mul_first_token".to_string())
    );

    store
        .set_secret(key, "mul_rotated_token")
        .expect("overwrite");
    assert_eq!(
        store.get_secret(key).expect("readback overwritten"),
        Some("mul_rotated_token".to_string())
    );

    store.delete_secret(key).expect("delete");
    assert_eq!(store.get_secret(key).expect("after delete"), None);
}

#[test]
fn secret_store_rejects_empty_key_and_empty_secret() {
    let store = InMemorySecretStore::new();

    assert_eq!(
        store.set_secret("   ", "mul_valid"),
        Err(SecretStoreError::InvalidKey)
    );
    assert_eq!(store.get_secret(""), Err(SecretStoreError::InvalidKey));
    assert_eq!(
        store.delete_secret("\t\n"),
        Err(SecretStoreError::InvalidKey)
    );
    assert_eq!(
        store.set_secret("multica:1", "   "),
        Err(SecretStoreError::InvalidSecret)
    );
}

#[test]
fn validate_secret_key_and_multica_pat_enforce_non_empty_values() {
    assert_eq!(validate_secret_key(""), Err(SecretStoreError::InvalidKey));
    assert_eq!(
        validate_secret_key("multica:1").expect("valid key"),
        "multica:1"
    );

    assert_eq!(
        validate_multica_pat("  "),
        Err(SecretStoreError::InvalidSecret)
    );
    assert_eq!(
        validate_multica_pat("  mul_abc123  ").expect("trimmed pat"),
        "mul_abc123"
    );
}

#[test]
fn keyring_validation_and_app_state_test_store_never_touch_os_keychain() {
    let keyring_store = KeyringSecretStore::default();
    assert_eq!(
        keyring_store.get_secret("   "),
        Err(SecretStoreError::InvalidKey)
    );
    assert_eq!(
        keyring_store.set_secret("multica:1", ""),
        Err(SecretStoreError::InvalidSecret)
    );

    let state = AppState::new(LocalDataService::new());
    state
        .secret_store
        .set_secret("multica:test-app-state", "mul_mem_only")
        .expect("app state secret store uses InMemorySecretStore in tests");
    assert_eq!(
        state
            .secret_store
            .get_secret("multica:test-app-state")
            .expect("get"),
        Some("mul_mem_only".to_string())
    );
}
