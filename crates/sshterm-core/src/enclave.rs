//! Apple Security.framework owns the key; the vault contains only a random lookup tag.
use crate::error::{Error, Result};
use crate::model::Id;
use russh::keys::{PublicKey, agent::AgentIdentity, ssh_key};
use std::ffi::{CString, c_char};

unsafe extern "C" {
    fn elti_enclave_create(id: *const c_char, out: *mut u8) -> i32;
    fn elti_enclave_sign(id: *const c_char, data: *const u8, len: usize, out: *mut u8) -> usize;
    fn elti_enclave_delete(id: *const c_char);
}
fn tag(id: Id) -> CString {
    CString::new(id.to_string()).expect("UUID has no NUL")
}
fn failed() -> Error {
    Error::coded(
        "enclaveUnavailable",
        "Secure Enclave operation was declined or unavailable",
        [],
    )
}
pub(crate) fn create(id: Id) -> Result<PublicKey> {
    let mut point = [0; 65];
    // SAFETY: the bridge writes exactly 65 bytes on success, and keeps no pointers.
    if unsafe { elti_enclave_create(tag(id).as_ptr(), point.as_mut_ptr()) } == 0 {
        return Err(failed());
    }
    let key = ssh_key::public::EcdsaPublicKey::from_sec1_bytes(&point).map_err(|_| failed())?;
    Ok(PublicKey::new(key.into(), ""))
}
pub(crate) fn delete(id: Id) {
    unsafe { elti_enclave_delete(tag(id).as_ptr()) }
}

pub(crate) struct Signer(pub Id);
impl russh::Signer for Signer {
    type Error = Error;
    async fn auth_sign(
        &mut self,
        _: &AgentIdentity,
        _: Option<russh::keys::HashAlg>,
        mut data: Vec<u8>,
    ) -> Result<Vec<u8>> {
        let id = self.0;
        tokio::task::spawn_blocking(move || {
            let mut der = [0; 72];
            // SAFETY: the bridge reads `len` bytes, writes at most 72 and retains nothing.
            let n = unsafe {
                elti_enclave_sign(
                    tag(id).as_ptr(),
                    data.as_ptr(),
                    data.len(),
                    der.as_mut_ptr(),
                )
            };
            let signature = p256::ecdsa::Signature::from_der(&der[..n]).map_err(|_| failed())?;
            let signature = ssh_key::Signature::try_from(signature).map_err(|_| failed())?;
            let blob = Vec::<u8>::try_from(signature).map_err(|_| failed())?;
            data.extend_from_slice(&(blob.len() as u32).to_be_bytes());
            data.extend(blob);
            Ok(data)
        })
        .await
        .map_err(|_| failed())?
    }
}
impl From<russh::SendError> for Error {
    fn from(_: russh::SendError) -> Self {
        Error::Ssh(russh::Error::SendError)
    }
}
