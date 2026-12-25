//! 认出本机导出去的批注，不当成作者的新批注。返稿的逐条对回由 T-540 做。

use super::Preview;
use crate::model::Comment;

/// 导出账里的一条批注。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Exported {
    /// 写进文件的 `w:id`、`paraId`、`durableId`。
    pub number: Option<u32>,
    pub para_id: Option<String>,
    pub durable_id: Option<String>,
    pub signed_by: Option<String>,
    /// 批注全文的摘要，算法和记账时同一个。
    pub digest: Vec<u8>,
}

fn same_id(comment: &Comment, row: &Exported) -> bool {
    let number = comment.id.parse::<u32>().ok();
    let text = |one: &Option<String>, two: &Option<String>| one.is_some() && one == two;
    (number.is_some() && number == row.number)
        || text(&comment.para_id, &row.para_id)
        || text(&comment.durable_id, &row.durable_id)
}

impl Preview {
    /// 编号对得上、文字也一样的认；编号换了的，文字和署名一样、账里只有一条才认。
    /// 编号相同而文字不同的不认。`digest` 是记账用的那个摘要算法。
    pub fn mark_own(&mut self, ledger: &[Exported], digest: impl Fn(&str) -> Vec<u8>) {
        self.own = self
            .document()
            .comments
            .iter()
            .map(|comment| {
                let sum = digest(&comment.text);
                let same_text = || ledger.iter().filter(|row| row.digest == sum);
                if same_text().any(|row| same_id(comment, row)) {
                    return true;
                }
                let mut signed = same_text().filter(|row| row.signed_by == comment.author);
                // 同一句话导出过好几条的（“请核实”），分不清是哪一条。
                let first = signed.next();
                first.is_some()
                    && signed.all(|row| Some(&row.number) == first.map(|one| &one.number))
            })
            .collect();
    }
}
