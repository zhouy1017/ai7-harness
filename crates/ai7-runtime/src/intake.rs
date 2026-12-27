//! 入库：模型说的话进库以前，引的原文逐字回稿件核对，没有来源的标出来。
//!
//! 对得上的，存稿件里的原文和位置，不存模型抄的。对不上的不冒充，照样留着那条发现，只是没有位置。

use ai7_protocol::{
    ops::manuscript::Paragraph,
    position::Position,
    work::{order::GapWhy, standard::Quoted},
};
use ai7_text::{Grounding, QuoteForm, TextRange, ground_quote};

use crate::ops::shown::Shown;

/// 核过的一处引文。位置和原文都是稿件里的。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grounded {
    /// 引文中间隔着原件里看不见的字的，那几个字也在里面：稿件里它们就夹在那儿。所以再给模型看，还要从稿件
    /// 重取，不能拿它发。
    pub seen: Quoted,
    /// 差几个空格、标点，宽松对上的。不能成批处理。
    pub loose: bool,
}

/// 回那一段里核对一条引文。`fix` 是要把整条引文换成的文字，有就一定要给，不然查不出抄走样的地方正好是要改的字。
///
/// 模型看的是去掉了看不见的字的那一份，所以对着那一份核，再换回稿件里的位置。
pub fn ground(paragraph: &Paragraph, quote: &str, fix: Option<&str>) -> Result<Grounded, GapWhy> {
    let shown = Shown::of(paragraph);
    match ground_quote(shown.text(), quote, fix) {
        Grounding::Found { range, form, .. } => {
            let at = shown.place(range).map_err(|_| GapWhy::Unplaced {})?;
            let Position { start, end, .. } = at;
            let quote = TextRange::new(start, end).slice(&paragraph.text);
            let quote = quote.map_err(|_| GapWhy::Unplaced {})?.to_owned();
            Ok(Grounded {
                seen: Quoted { at, quote },
                loose: form == QuoteForm::Loose,
            })
        }
        // 说得出的话在，可是不止一处，或者抄走样的正好是要改的字：指的是哪里，不猜。
        Grounding::NotUnique(_) | Grounding::Clash => Err(GapWhy::Unplaced {}),
        Grounding::Missing => Err(GapWhy::QuoteNotFound {}),
    }
}

/// 一条结论依据的来源。空的、只有空格标点的，都算没有来源：交回空的，存进 `findings.basis`，界面照它标
/// “未核实”。模型自己说核过了不算。
pub fn basis(said: Option<&str>) -> Option<&str> {
    let said = said?.trim();
    said.contains(char::is_alphanumeric).then_some(said)
}
