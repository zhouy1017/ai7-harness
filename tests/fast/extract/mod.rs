//! 从资料里取字、分段、切块，看能不能用。由 T-526 写。样本都是这里现拼的自拟内容。

mod chunks;
mod files;
mod formats;
mod pdf;

use ai7_library::extract::{Extracted, Limits, Reason, extract};

fn read(bytes: &[u8]) -> Extracted {
    match extract(bytes, &Limits::default()) {
        Ok(read) => read,
        Err(refused) => panic!("被拒：{refused}"),
    }
}

fn refusal(bytes: &[u8], limits: &Limits) -> Option<Reason> {
    extract(bytes, limits).err().map(|refused| refused.reason)
}

fn texts(of: &Extracted) -> Vec<&str> {
    of.paragraphs.iter().map(|p| p.text.as_str()).collect()
}
