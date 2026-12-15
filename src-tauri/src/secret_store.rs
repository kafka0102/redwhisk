use std::collections::HashMap;
use std::fmt;
use std::sync::Mutex;

pub const DEFAULT_KEYRING_SERVICE: &str = "com.redwhisk.multica";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretStoreError {
    InvalidKey,
    InvalidSecret,
    BackendUnavailable(String),
    Io(String),
}

impl fmt::Display for SecretStoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidKey => write!(f, "secret key must not be empty"),
            Self::InvalidSecret => write!(f, "secret value must not be empty"),
            Self::BackendUnavailable(msg) => write!(f, "secret store backend unavailable: {msg}"),
            Self::Io(msg) => write!(f, "secret store error: {msg}"),
        }
    }
}

impl std::error::Error for SecretStoreError {}

pub trait SecretStore: Send + Sync {
    fn get_secret(&self, key: &str) -> Result<Option<String>, SecretStoreError>;
    fn set_secret(&self, key: &str, value: &str) -> Result<(), SecretStoreError>;
    fn delete_secret(&self, key: &str) -> Result<(), SecretStoreError>;
}

pub fn validate_secret_key(key: &str) -> Result<&str, SecretStoreError> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err(SecretStoreError::InvalidKey);
    }
    Ok(trimmed)
}

pub fn validate_multica_pat(pat: &str) -> Result<&str, SecretStoreError> {
    let trimmed = pat.trim();
    if trimmed.is_empty() {
        return Err(SecretStoreError::InvalidSecret);
    }
    Ok(trimmed)
}

#[derive(Debug, Clone)]
pub struct KeyringSecretStore {
    service: String,
}

impl Default for KeyringSecretStore {
    fn default() -> Self {
        Self {
            service: DEFAULT_KEYRING_SERVICE.to_string(),
        }
    }
}

impl KeyringSecretStore {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    fn entry(&self, key: &str) -> Result<keyring::Entry, SecretStoreError> {
        let valid_key = validate_secret_key(key)?;
        keyring::Entry::new(&self.service, valid_key).map_err(map_keyring_error)
    }
}

impl SecretStore for KeyringSecretStore {
    fn get_secret(&self, key: &str) -> Result<Option<String>, SecretStoreError> {
        let entry = self.entry(key)?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(map_keyring_error(err)),
        }
    }

    fn set_secret(&self, key: &str, value: &str) -> Result<(), SecretStoreError> {
        let entry = self.entry(key)?;
        let valid_value = validate_multica_pat(value)?;
        entry.set_password(valid_value).map_err(map_keyring_error)
    }

    fn delete_secret(&self, key: &str) -> Result<(), SecretStoreError> {
        let entry = self.entry(key)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(map_keyring_error(err)),
        }
    }
}

fn map_keyring_error(err: keyring::Error) -> SecretStoreError {
    match err {
        keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_) => {
            SecretStoreError::BackendUnavailable(err.to_string())
        }
        keyring::Error::Invalid(_, _) => SecretStoreError::InvalidKey,
        other => SecretStoreError::Io(other.to_string()),
    }
}

#[derive(Debug, Default)]
pub struct InMemorySecretStore {
    entries: Mutex<HashMap<String, String>>,
}

impl InMemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretStore for InMemorySecretStore {
    fn get_secret(&self, key: &str) -> Result<Option<String>, SecretStoreError> {
        let valid_key = validate_secret_key(key)?;
        let guard = self
            .entries
            .lock()
            .map_err(|_| SecretStoreError::BackendUnavailable("mutex poisoned".to_string()))?;
        Ok(guard.get(valid_key).cloned())
    }

    fn set_secret(&self, key: &str, value: &str) -> Result<(), SecretStoreError> {
        let valid_key = validate_secret_key(key)?;
        let valid_value = validate_multica_pat(value)?;
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| SecretStoreError::BackendUnavailable("mutex poisoned".to_string()))?;
        guard.insert(valid_key.to_string(), valid_value.to_string());
        Ok(())
    }

    fn delete_secret(&self, key: &str) -> Result<(), SecretStoreError> {
        let valid_key = validate_secret_key(key)?;
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| SecretStoreError::BackendUnavailable("mutex poisoned".to_string()))?;
        guard.remove(valid_key);
        Ok(())
    }
}

#[cfg(test)]
#[path = "secret_store_tests.rs"]
mod secret_store_tests;
