//! 版面和判断的门限，集中在这一处。全部是初值，等拿到真实的样本再调。长度以“一个字”（字号）为单位。
//!
//! 【待验】只用现拼的样本对过；没有方正排版的老书、双栏学报和真扫描件的识别层。

/// 拼行：中线差不到半个字算同一行。
pub(super) const SAME_LINE: f32 = 0.5;
/// 分栏：版心里的竖直空白至少这么宽。
pub(super) const GUTTER_WIDTH: f32 = 1.5;
/// 分栏：空白要贯穿至少这么多的行（跨过它的行最多占剩下的）。
pub(super) const GUTTER_ROWS: f32 = 0.6;
/// 分栏：两边各至少几行。
pub(super) const COLUMN_ROWS: usize = 2;
/// 分栏：两边每行宽度的中位数至少这么多字，免得把目录的页码当一栏。
pub(super) const COLUMN_WIDTH: f32 = 6.0;
/// 分栏：右边那一栏过半的行要从差不多的地方起。
pub(super) const COLUMN_ALIGN: f32 = 2.5;

/// 页眉页脚：至少几页重复。
pub(super) const HEAD_PAGES: usize = 3;
/// 页眉页脚：占同侧页的几成。
pub(super) const HEAD_SHARE: f32 = 0.5;
/// 页眉页脚：和里面一行的距离要超过正文行距的几倍，或者字号不同。
pub(super) const HEAD_APART: f32 = 1.15;
pub(super) const HEAD_SIZE_DIFFERS: f32 = 0.1;
/// 页眉页脚：最多这么多字。
pub(super) const HEAD_CHARACTERS: usize = 40;

/// 接段：离右边界不超过这么远算排满了。
pub(super) const FULL_SLACK: f32 = 1.6;
/// 接段：比左边界缩进超过这么多算另起一段。
pub(super) const INDENT: f32 = 1.0;
/// 接段：行距超过正文行距的几倍算另起一段。
pub(super) const PARAGRAPH_GAP: f32 = 1.4;
/// 接段：字号差超过几成算另起一段。
pub(super) const SIZE_BREAK: f32 = 0.12;
/// 接段：左边界相差这么多以内算同一栏。
pub(super) const MARGIN_GROUP: f32 = 4.0;
/// 西文单词之间的空。
pub(super) const WORD_GAP: f32 = 0.2;
/// 同一个字在这么近的地方画两遍算一个。
pub(super) const OVERPRINT: f32 = 0.1;

/// 脚注：字号小于正文的几倍。
pub(super) const NOTE_SIZE: f32 = 0.9;

/// 藏字：字号小于这么多磅。
pub(super) const TINY_POINTS: f32 = 2.0;
/// 藏字：颜色三个分量都不低于它算白。
pub(super) const WHITE: f32 = 0.98;
/// 图盖住页面的几成算大图（扫描件的底图）。
pub(super) const BIG_IMAGE: f32 = 0.5;
/// 核实图文绘制顺序时，表单最多嵌套这么多层。
pub(super) const FORM_PAINT_DEPTH: usize = 32;

/// 平均每页不到这么多字按扫描件（0.8.2 的数）。
pub(super) const SCAN_LETTERS_PER_PAGE: usize = 8;
/// 乱码字占比。
pub(super) const GARBLED_SHARE: f32 = 0.2;
pub(super) const PRIVATE_SHARE: f32 = 0.01;

/// 切块：块边界之间至少这么多字，最多这么多字。
pub(super) const CHUNK_MIN: usize = 300;
pub(super) const CHUNK_MAX: usize = 500;
