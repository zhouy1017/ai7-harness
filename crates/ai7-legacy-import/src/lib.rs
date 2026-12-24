//! 只读升迁 0.8.2 及更早的旧库。

#[cfg(test)]
use ai7_tests as _;

pub mod core;
#[cfg(feature = "default-locations")]
pub mod default_locations;
pub mod reports;
pub mod rest;
