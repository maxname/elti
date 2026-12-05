//! Saved terminal transport. Missing fields in older vaults mean SSH.
use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Transport {
    #[default]
    Ssh,
    Telnet,
    Serial(SerialSettings),
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SerialSettings {
    pub baud: u32,
    pub data_bits: u8,
    pub parity: Parity,
    pub stop_bits: u8,
    pub flow: Flow,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Parity {
    None,
    Odd,
    Even,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Flow {
    None,
    Software,
    Hardware,
}
impl SerialSettings {
    pub fn validate(&self) -> Result<()> {
        if self.baud == 0
            || self.baud > 4_000_000
            || !(5..=8).contains(&self.data_bits)
            || !(1..=2).contains(&self.stop_bits)
        {
            return Err(Error::coded(
                "serialSettings",
                "invalid serial parameters",
                [],
            ));
        }
        Ok(())
    }
}
