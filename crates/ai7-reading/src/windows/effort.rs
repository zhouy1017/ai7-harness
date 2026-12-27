//! 慢的几处做了多少次事。只在本模块的单元测试里记，别处什么也不做。

#[derive(Debug, Clone, Copy)]
pub(super) enum Step {
    /// 算一次整段的内容标记。
    Print,
    /// 为了按位置取文字走过的字。
    Walked,
    /// 缺口找块时看过的片。
    GapPiece,
    /// 分窗时估一次装量。
    Load,
}

#[cfg(test)]
thread_local! {
    static DONE: std::cell::Cell<[usize; 4]> = const { std::cell::Cell::new([0; 4]) };
}

#[cfg_attr(not(test), allow(unused_variables))]
pub(super) fn note(step: Step, many: usize) {
    #[cfg(test)]
    DONE.with(|done| {
        let mut all = done.get();
        all[step as usize] += many;
        done.set(all);
    });
}

/// 到现在记了几次，取走后清零。
#[cfg(test)]
pub(super) fn taken(step: Step) -> usize {
    DONE.with(|done| {
        let mut all = done.get();
        let many = std::mem::take(&mut all[step as usize]);
        done.set(all);
        many
    })
}

#[cfg(test)]
mod tests {
    use std::str::FromStr;

    use ai7_protocol::{
        ids::ParagraphId,
        ops::{
            findings::{CoverageGap, CoverageStage, CoverageState, GapNext},
            review::ReviewRange,
        },
        work::order::{Span, Spot},
    };

    use super::{Step, taken};
    use crate::windows::{
        Calibration, Chapter, Limits, Paragraph, Role, Route, Scope, chunk, plan, work,
    };

    fn pid(number: usize) -> ParagraphId {
        ParagraphId::from_str(&format!("00000000-0000-4000-8000-{number:012}")).unwrap()
    }

    fn book(texts: &[String]) -> Vec<Chapter<'_>> {
        vec![Chapter {
            id: None,
            volume: None,
            paragraphs: texts
                .iter()
                .enumerate()
                .map(|(number, text)| Paragraph {
                    id: pid(number),
                    role: Role::Body,
                    text,
                })
                .collect(),
        }]
    }

    #[test]
    fn a_long_paragraph_is_marked_once_and_not_walked_again_for_every_piece() {
        let chars = 300_000;
        let text = ["一句二十个字的话一句二十个字的话一二三。".repeat(chars / 20)];
        let view = book(&text);
        taken(Step::Print);
        taken(Step::Walked);
        let blocks = chunk(&view, &[]);
        assert!(blocks.len() >= 100);
        assert_eq!(taken(Step::Print), 1);
        assert!(taken(Step::Walked) < chars * 4);
        // 有旧块表时也一样。
        assert_eq!(chunk(&view, &blocks), blocks);
        assert_eq!(taken(Step::Print), 1);
        assert!(taken(Step::Walked) < chars * 4);
    }

    #[test]
    fn a_gap_is_looked_up_by_paragraph_number_not_by_scanning_every_block() {
        let texts: Vec<String> = (0..3000).map(|_| "字".repeat(100)).collect();
        let blocks = chunk(&book(&texts), &[]);
        assert!(blocks.len() >= 90);
        let gaps: Vec<CoverageGap> = (0..3000)
            .map(|at| {
                let spot = |offset| Spot {
                    paragraph: pid(at),
                    offset,
                };
                CoverageGap {
                    stage: CoverageStage::CloseCheck,
                    state: CoverageState::Unchecked,
                    chapter: None,
                    spans: vec![Span {
                        from: spot(0),
                        to: spot(100),
                    }],
                    why: None,
                    task: None,
                    finding: None,
                    mark: None,
                    next: GapNext::Fill,
                }
            })
            .collect();
        let chapters = [None];
        let scope = Scope {
            blocks: &blocks,
            chapters: &chapters,
            gaps: &gaps,
            ..Scope::default()
        };
        taken(Step::GapPiece);
        let filled = work(
            &ReviewRange::Gaps {
                chapters: Vec::new(),
                states: Vec::new(),
            },
            &scope,
        );
        assert_eq!(filled.blocks.len(), blocks.len());
        // 每处看自己那一片和下一片。
        assert!(taken(Step::GapPiece) <= 2 * gaps.len());
    }

    #[test]
    fn many_short_paragraphs_do_not_make_the_windows_rescan() {
        let texts: Vec<String> = (0..20_000).map(|_| "字".repeat(20)).collect();
        let limits = Limits {
            route: Route::Direct,
            context_tokens: 1_000_000,
            max_output_tokens: 32_000,
            fixed_tokens: 5000,
        };
        taken(Step::Load);
        let windows = plan(&book(&texts), limits, Calibration::default()).unwrap();
        assert!(windows.len() >= 4);
        let held: usize = windows
            .iter()
            .flat_map(|window| &window.parts)
            .map(|part| part.own.len())
            .sum();
        assert_eq!(held, texts.len());
        assert!(taken(Step::Load) < 50_000);
    }
}
