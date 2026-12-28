//! 给总管看的叫法。给编辑看的话在界面那边（`web/src/features/why/words.ts`），不从这里取。

use ai7_protocol::work::{
    order::{GapWhy, Need, Target, WorkKind},
    status::{Refusal, ReplanWhy, TaskState},
    terms::{DocumentKind, Operator},
};

use super::tuning::{ECHO_CHARS, NAMES_SAID};

pub(super) const fn work(work: WorkKind) -> &'static str {
    match work {
        WorkKind::LocalCheck => "本地规则检查",
        WorkKind::Recheck => "复审候选",
        WorkKind::CloseCheck => "分段细查",
        WorkKind::Scan => "单轮专项",
        WorkKind::DeepRead => "连贯深读",
        WorkKind::Reconcile => "跨章核对",
        WorkKind::Report => "审稿报告",
        WorkKind::RewriteSelection => "改这段",
        WorkKind::Ask => "提问",
        WorkKind::SetStandard => "定审阅标准",
        WorkKind::BuildArchive => "记章条目",
        WorkKind::RewriteComments => "重写评语",
        WorkKind::DerivedDocument => "衍生文章",
        WorkKind::Plan => "排计划",
        WorkKind::FactCheck => "联网核查",
        WorkKind::CompareDocument => "文档逐条核对",
        WorkKind::CompareVolumes => "跨卷核对",
        WorkKind::SampleReview => "抽样复核",
        WorkKind::SeriesArchive => "合并书系档案",
        WorkKind::Translate => "翻译资料",
        WorkKind::ArrangeWords => "整理字表",
        WorkKind::DraftSkill => "起草技能",
        WorkKind::Learn => "归纳规则和习惯",
        WorkKind::Converse => "工作区对话",
    }
}

pub(super) const fn document(kind: DocumentKind) -> &'static str {
    match kind {
        DocumentKind::EditorialReport => "审读报告",
        DocumentKind::AuthorReport => "给作者的修改意见",
        DocumentKind::ItemizedReport => "条目式专项报告",
        DocumentKind::Press => "新闻稿",
        DocumentKind::Synopsis => "内容简介",
        DocumentKind::AuthorBio => "作者简介",
        DocumentKind::Recommendation => "编辑推荐语",
        DocumentKind::BookNews => "书讯",
        DocumentKind::Outline => "给作者的提纲",
        DocumentKind::CastList => "人物表",
        DocumentKind::SettingsBook => "设定集",
        DocumentKind::Recap => "前情提要",
        DocumentKind::CoverCopy => "封面文案",
        DocumentKind::SocialPost => "社交媒体文案",
        DocumentKind::ChapterSynopsis => "分章梗概",
        DocumentKind::Custom => "本社自定的文档",
    }
}

pub(super) const fn target(target: Target) -> &'static str {
    match target {
        Target::Manuscript { .. } => "稿件",
        Target::Chapter { .. } => "一章",
        Target::Mark { .. } => "一条标记",
        Target::Document { .. } => "一份文档",
    }
}

/// 交稿的算子交的是什么。别的算子不交稿。
pub(super) fn delivers(op: Operator, kind: Option<DocumentKind>) -> Option<&'static str> {
    match op {
        Operator::EmitMarks => Some("发现"),
        Operator::EmitDocument => Some(kind.map_or("文档", document)),
        Operator::EmitScoreEvidence => Some("评分"),
        Operator::EmitArchive => Some("档案"),
        _ => None,
    }
}

pub(super) const fn need(need: Need) -> &'static str {
    match need {
        Need::ToolLoop => "多轮取材料",
        Need::WebSearch => "联网搜索",
    }
}

pub(super) const fn state(state: TaskState) -> &'static str {
    match state {
        TaskState::Waiting => "没开始",
        TaskState::Running => "在做",
        TaskState::Done => "做完",
        TaskState::DoneWithGaps => "做完但有缺口",
        TaskState::Interrupted => "停着",
        TaskState::Cancelled => "取消",
        TaskState::Failed => "没做成",
    }
}

pub(super) const fn replan(why: ReplanWhy) -> &'static str {
    match why {
        ReplanWhy::Blocked => "停放的单挡住了后面",
        ReplanWhy::NewQuestions => "新的未决项超出了计划",
        ReplanWhy::RequestChanged => "编辑改了要求",
        ReplanWhy::Stalled => "连着两次没有进展",
    }
}

/// 为什么没有做到。
pub(super) fn why(why: &GapWhy) -> String {
    let fixed = match why {
        GapWhy::OpNotAllowed { op } => return format!("越权：这类工作不能用 {}", op.name()),
        GapWhy::ToolMissing { need: lack } => return format!("缺工具：没有{}", need(*lack)),
        GapWhy::Blocked { order } => return format!("等着的 {} 没有做成", order.0),
        GapWhy::ProviderError { status } => {
            let status = status.map_or("没有给状态码".to_owned(), |code| {
                format!("状态码 {code}")
            });
            return format!("服务商报错，{status}");
        }
        GapWhy::Refused { refusal } => match refusal {
            Refusal::RateLimited => "服务商限流，等一会儿再发",
            Refusal::BalanceExhausted => "账号余额用尽",
            Refusal::WindowExhausted => "这一时段的额度用尽",
            Refusal::ContextTooLong => "内容太长，模型一次装不下",
            Refusal::Truncated => "写到一次能写的上限，停在半截",
        },
        GapWhy::OutsideGrant {} => "要用的材料不在授权里",
        GapWhy::NoModel {} => "要用的那一档还没有配模型",
        GapWhy::SameError {} => "同样的错连着出",
        GapWhy::NoProgress {} => "提醒过、重排过，还是没有进展",
        GapWhy::ServiceDown {} => "模型服务连不上",
        GapWhy::BadAnswer {} => "答复不合格式，重问过一次还是不行",
        GapWhy::ResultUnknown {} => "发出去了，不知道服务商收没收到，等编辑看",
        GapWhy::KeyRejected {} => "密钥被拒，或者登录失效",
        GapWhy::ModelMissing {} => "服务商没有这个模型",
        GapWhy::WouldNotAnswer {} => "模型不肯答",
        GapWhy::NotReadWhole {} => "前文半路被压缩，这一遍不算读过",
        GapWhy::StorageFailed {} => "本机存不下发送记录",
        GapWhy::Skipped {} => "跳过了，没有核",
        GapWhy::Unplaced {} => "在现在的稿件里认不准是哪一处",
        GapWhy::QuoteNotFound {} => "引文回稿件核不上",
        GapWhy::Spoiler {} => "写出来的会泄底",
        GapWhy::Withdrawn {} => "编辑取消了这一部分",
        GapWhy::RolledBack {} => "用的技能退了版，要重查",
        GapWhy::DraftReplaced {} => "稿件换了一稿",
        GapWhy::Restored {} => "从备份恢复的，不知道做到了哪里",
        GapWhy::ForeignText {} => "读过外来材料，不能再做这一步",
        GapWhy::PersonalTaste {} => "找错和判断对错时不能用个人偏好",
        GapWhy::OldNotUpdated {} => "旧结论还没更新，不能算作已核",
        GapWhy::SourceStale {} => "作为依据的来源已过期，需要重新核实",
        GapWhy::MustRedo {} => "之前的结果已作废，这部分要重做",
        GapWhy::NotCompared {} => "新旧结果还没比过，暂时不能换用新的",
        GapWhy::ToolsNotProvenOff {} => "还不能确认这个客户端的工具已全部关闭，不能把稿件发给它",
    };
    fixed.to_owned()
}

/// 几个名字排在一起，太长的截短，太多的只说前面几个，写明一共几个。
pub(super) fn few(names: impl IntoIterator<Item = impl AsRef<str>>) -> String {
    let short = |name: &str| -> String { one_line(name).chars().take(ECHO_CHARS).collect() };
    let names: Vec<_> = names.into_iter().map(|name| short(name.as_ref())).collect();
    match names.len() {
        ..=NAMES_SAID => names.join("、"),
        count => format!("{}等 {count} 个", names[..NAMES_SAID].join("、")),
    }
}

/// 压成一行：模型写的字和材料里的字不许自己起一行，冒充别的栏目。
pub(super) fn one_line(text: &str) -> String {
    let mut line = String::with_capacity(text.len());
    for word in text.split(breaks_line).filter(|part| !part.is_empty()) {
        if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(word.trim());
    }
    line
}

/// 会另起一行，或者看不见的控制字。
pub(super) fn breaks_line(one: char) -> bool {
    one.is_control() || matches!(one, '\u{2028}' | '\u{2029}')
}

/// 有没有看得见的字。只有标点、空白和零宽字符的不算。
pub(super) fn has_words(text: &str) -> bool {
    // 这几个在字符表里算字母，画出来却是空的。
    let blank = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}'];
    text.chars()
        .any(|one| one.is_alphanumeric() && !blank.contains(&one))
}
