//! What sync (`crate::sync`) reads of the vault and writes back, under the
//! same lock and the same checks as every other change.

use super::Vault;
use crate::error::{Error, Result};
use crate::model::VaultData;

impl Vault {
    /// Reads the records as they are now. Fails while the vault is locked:
    /// an empty vault is not to be taken for one whose records were deleted.
    pub(crate) fn sync_read<T>(&self, read: impl FnOnce(&VaultData) -> T) -> Result<T> {
        if self.is_read_only() {
            return Err(Error::ReadOnly);
        }
        let data = self.data();
        self.ensure_unlocked()?;
        Ok(read(&data))
    }

    /// Changes the records and writes the vault, as any edit does; the known
    /// hosts' watch is told, as records that came in may include some.
    pub(crate) fn sync_change<T>(
        &self,
        change: impl FnOnce(&mut VaultData) -> Result<T>,
    ) -> Result<T> {
        let out = self.mutate(change)?;
        self.known_hosts_changed();
        Ok(out)
    }
}
