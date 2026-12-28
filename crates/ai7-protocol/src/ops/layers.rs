//! 三层：本社、书系、本书。规则、规范文件、资料、技能的启用和规则建议都按它分，下层优先。
//!
//! 本书一层的在这本书自己的库里，另两层在本社库里。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    fixed::named,
    ids::{ManuscriptId, SeriesId},
};

named! {
    /// 归哪一层。
    RuleLayer {
        /// 本社。
        House,
        /// 一个书系。
        Series,
        /// 一本书。
        Book,
    }
}

/// 哪一层的，连同是哪个书系、哪本书。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(tag = "layer", rename_all = "snake_case", deny_unknown_fields)]
pub enum LayerOf {
    House {},
    Series { series: SeriesId },
    Book { manuscript: ManuscriptId },
}

impl LayerOf {
    pub const fn layer(self) -> RuleLayer {
        match self {
            Self::House {} => RuleLayer::House,
            Self::Series { .. } => RuleLayer::Series,
            Self::Book { .. } => RuleLayer::Book,
        }
    }

    /// 在哪本书自己的库里。空的在本社库。
    pub const fn in_book(self) -> Option<ManuscriptId> {
        match self {
            Self::Book { manuscript } => Some(manuscript),
            Self::House {} | Self::Series { .. } => None,
        }
    }
}
