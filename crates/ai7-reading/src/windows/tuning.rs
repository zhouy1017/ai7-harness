//! 切块、分窗、抽样的数值，集中在这一处。全部是初值【待验】。

/// 细查一块的目标字数。
pub(super) const BLOCK_TARGET: u32 = 3000;
/// 一块的上限。章尾并进来的不足下限的部分，可以让它超出这个数，超不过一个下限。
pub(super) const BLOCK_MAX: u32 = 5000;
/// 章尾不足这个数的并进前一块。
pub(super) const BLOCK_MIN: u32 = 1000;
/// 目标前后这么多字以内算“附近”，优先在这里面的场景分隔、小标题处断开。
pub(super) const BLOCK_NEAR: u32 = 1000;
/// 只读的前文、后文大约多少字。
pub(super) const CONTEXT_BEFORE: u32 = 400;
pub(super) const CONTEXT_AFTER: u32 = 200;
/// 只读前后文的硬上限：约定字数的这么多倍，没有句号的长段也不超过。
pub(super) const CONTEXT_HARD: u32 = 2;

/// 起算时每字几 token，以千分之一计。1000 就是一字一 token。
pub(super) const TOKENS_PER_MILLE: u32 = 1000;
/// 这个范围以外的用量明显不对，不采用。
pub(super) const TOKENS_PER_MILLE_FLOOR: u32 = 300;
pub(super) const TOKENS_PER_MILLE_CEILING: u32 = 3000;
/// 校准看最近几次用量，取中间那一个。
pub(super) const CALIBRATION_SAMPLES: usize = 5;
/// 通读时每一章（或一章的一段）要交的章条目和评估笔记字数。
pub(super) const ENTRY_CHARS: u64 = 800 + 300;
/// 发现、状态记录和断言另按正文的千分之几算。
pub(super) const OTHER_OUTPUT_PER_MILLE: u64 = 200;
/// 单次最大输出只算用得上这么多（千分之几），留出余量。
pub(super) const OUTPUT_USABLE_PER_MILLE: u64 = 600;
/// 通读窗口装的少于均值的这么多（千分之几），就算“很小”，尽量避免。
pub(super) const SMALL_PER_MILLE: u64 = 500;

/// 装不下的章分窗时，零碎的段先并成一块再排：每块最多是一窗能装的几分之一。
pub(super) const WINDOW_GRAINS: u32 = 64;

/// 各通道验证过的有效长度（token）。出处是 04 号报告 3.2 节。
pub(super) const DIRECT_TOKENS: u32 = 500_000;
pub(super) const CLAUDE_CLIENT_TOKENS: u32 = 300_000;
pub(super) const CODEX_CLIENT_TOKENS: u32 = 200_000;
pub(super) const DOUBAO_256K_TOKENS: u32 = 200_000;
pub(super) const GPT_DIRECT_TOKENS: u32 = 270_000;

/// 定审阅标准时抽样各部分的字数，加起来就是总上限。
pub(super) const SAMPLE_OPENING: u32 = 1000;
pub(super) const SAMPLE_ENDING: u32 = 600;
pub(super) const SAMPLE_SIGNATURES: u32 = 1000;
pub(super) const SAMPLE_QUOTED: u32 = 1200;
pub(super) const SAMPLE_OTHER_GENRE: u32 = 1200;
pub(super) const SAMPLE_PLACES: u32 = 3000;
/// 全书分成几处各取一点。
pub(super) const SAMPLE_PARTS: usize = 10;
/// 一段最多取多少字。
pub(super) const SAMPLE_EACH: u32 = 300;
/// 落款最长多少字。
pub(super) const SIGNATURE_CHARS: u32 = 40;
/// 引号里连着这么多字才算引文，短对话不算。
pub(super) const QUOTED_SPAN: u32 = 15;
/// 文言虚字占到千分之几算文言。
pub(super) const CLASSICAL_PER_MILLE: u32 = 80;
/// 诗行最长多少字，连着几行才算。
pub(super) const VERSE_CHARS: u32 = 24;
pub(super) const VERSE_LINES: usize = 3;
