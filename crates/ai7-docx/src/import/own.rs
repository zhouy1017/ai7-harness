//! 认出本机导出去的批注，不当成作者的新批注。返稿的逐条对回由 T-540 做。

use std::str::FromStr;

use ai7_protocol::ids::{MarkId, ReplyId, SourceId};
use ai7_text::fingerprint;

use super::Preview;
use crate::model::Comment;

/// 从这里导出去又收回来的批注算编辑自己的，书库不给它记导入编号；回复谁写的都不记。所以它们的号不随机给，
/// 由这一次导入的来源号和它是第几条算出来：导入照它给号，导出照它再算一遍，号一样就是那一条，字怎么改都认得。
///
/// 来源号每次导入各不相同，存在书库里，同一份原件收几次，算出来的号也不会撞。`nth` 是
/// [`Manuscript::comments`](super::Manuscript::comments) 里的第几条，跨段的一条各部分各有各的号。
pub fn own_mark(source: SourceId, nth: usize) -> MarkId {
    number("批注", source, nth)
}

/// 原件里带来的一条回复的号，见 [`own_mark`]。`comment` 是原件里的第几条批注。话照原件收，一个字没有去。
pub fn old_reply(source: SourceId, comment: usize) -> ReplyId {
    number("回复", source, comment)
}

/// 从这里导出去又收回来的一条回复，收的时候去掉了末尾的短号。号和 [`old_reply`] 的不同：导出时只看号，就知道
/// 拿原件里的哪一句话来比，不看话像不像带着短号。
pub fn own_reply(source: SourceId, comment: usize) -> ReplyId {
    number("去了短号的回复", source, comment)
}

/// 写成第 8 版（自己定的算法）的 UUID，和随机给的第 4 版不会撞。
fn number<T: FromStr>(what: &str, source: SourceId, nth: usize) -> T {
    let sum = fingerprint(&format!("ai7/收回来的{what}/1/{source}/{nth}"));
    let sum = sum & !(0xf << 76) & !(0x3 << 62) | 0x8 << 76 | 0x2 << 62;
    let id = format!("{sum:032x}").parse();
    id.unwrap_or_else(|_| unreachable!("三十二位十六进制就是一个号"))
}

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

impl Exported {
    /// 编号对得上。文字一样不一样另看摘要。
    pub fn same_id(&self, comment: &Comment) -> bool {
        let number = comment.id.parse::<u32>().ok();
        let text = |one: &Option<String>, two: &Option<String>| one.is_some() && one == two;
        (number.is_some() && number == self.number)
            || text(&comment.para_id, &self.para_id)
            || text(&comment.durable_id, &self.durable_id)
    }
}

/// 原件里的一条批注是不是从这里导出去的。
#[derive(Clone, Copy, Default)]
pub(super) struct Own {
    pub ours: bool,
    /// 查得到来源，是编辑这边写的，不是作者修订的说明。
    pub typed: bool,
}

impl Preview {
    /// 编号对得上、文字也一样的认；编号换了的，文字和署名一样、账里只有一条才认。
    /// 编号相同而文字不同的不认。`digest` 是记账用的那个摘要算法。
    /// `typed`：账里的第几行，查得到是编辑这边写的，不是作者修订的说明。查不到的算不是。
    pub fn mark_own(
        &mut self,
        ledger: &[Exported],
        typed: impl Fn(usize) -> bool,
        digest: impl Fn(&str) -> Vec<u8>,
    ) {
        self.own = self
            .document()
            .comments
            .iter()
            .map(|comment| {
                let sum = digest(&comment.text);
                let same_text = ledger.iter().enumerate();
                let same_text: Vec<_> = same_text.filter(|row| row.1.digest == sum).collect();
                // 同一条导出过几次，账里就有几行。有一行查得到来源就知道了。
                let known = |rows: &[(usize, &Exported)]| Own {
                    ours: !rows.is_empty(),
                    typed: rows.iter().any(|row| typed(row.0)),
                };
                let same = |test: &dyn Fn(&Exported) -> bool| -> Vec<(usize, &Exported)> {
                    let rows = same_text.iter().copied();
                    rows.filter(|row| test(row.1)).collect()
                };
                let numbered = same(&|row| row.same_id(comment));
                if !numbered.is_empty() {
                    return known(&numbered);
                }
                let signed = same(&|row| row.signed_by == comment.author);
                // 同一句话导出过好几条的（“请核实”），分不清是哪一条。
                match signed.iter().all(|row| row.1.number == signed[0].1.number) {
                    true => known(&signed),
                    false => Own::default(),
                }
            })
            .collect();
    }
}

/// 去掉导出时加在批注末尾的短号，如“〔12〕”。没有就是空的。只看字形，作者自己也写得出这样的尾巴：先认准了是
/// 从这里导出去的，才能照它去。
pub fn without_code(text: &str) -> Option<&str> {
    let (body, code) = text.strip_suffix('〕')?.rsplit_once('〔')?;
    let number = !code.is_empty() && code.bytes().all(|one| one.is_ascii_digit());
    number.then_some(body)
}
