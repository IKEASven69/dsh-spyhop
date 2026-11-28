//! archmap 引擎库。
//!
//! 写仓纪律（docs/api-contract.md §3）：本库的 open/scan/graph 路径一律只读；
//! 只有显式写操作（project/init、feature create/update/delete、layout/save、
//! source/bind、reanchor/confirm）才会创建或修改目标仓的 `.archmap/`。

pub mod cache;
pub mod diff;
pub mod freshness;
pub mod fsutil;
pub mod layout;
pub mod protocol;
pub mod scanner;

/// 协议版本（features/layout/sources 的 `version` 字段，v0 恒 0）。
pub const PROTOCOL_VERSION: u32 = 0;
