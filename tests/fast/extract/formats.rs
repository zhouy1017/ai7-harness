use ai7_library::extract::{Format, Kind, Limits, Reason, Why, extract, from_paragraphs, sniff};

use super::{files::zip, read, refusal, texts};

fn small(change: impl FnOnce(&mut Limits)) -> Limits {
    let mut limits = Limits::default();
    change(&mut limits);
    limits
}

fn headings(of: &ai7_library::extract::Extracted) -> Vec<(Option<u8>, &str)> {
    of.paragraphs
        .iter()
        .map(|p| (p.heading, p.text.as_str()))
        .collect()
}

fn hidden(of: &ai7_library::extract::Extracted) -> Vec<&str> {
    of.removed
        .iter()
        .filter(|r| r.why == Why::Hidden)
        .map(|r| r.text.as_str())
        .collect()
}

fn html(text: &str) -> ai7_library::extract::Extracted {
    read(text.as_bytes())
}

fn no(text: &str) -> Option<Reason> {
    refusal(text.as_bytes(), &Limits::default())
}

#[test]
fn a_web_page_reads_what_a_reader_sees() {
    let page = r#"<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>春日 &amp; 河流</title>
<style>p { color: red } </p></style><script>document.write("<p>不该读到</p>")</script></head>
<body>
<!-- 一段注释 <p>也不读</p> -->
<h1>第一章　春</h1>
<p>她推开窗。风从<b>河上</b>吹来，带着潮湿的气味！</p>
<div>外层<div>内层文字</div>收尾</div>
<ul><li>第一项<li>第二项</ul>
<p>第一行<br>第二行<br><br>换段之后</p>
<pre>  保留
    换行</pre>
<h3 class="x" data-note='a > b'>小节&nbsp;标题</h3>
<p>实体：&#x4E2D;&#25991; &mdash; &copy &unknown; &lt;b&gt;
<p>没有闭合的段落
<noscript><p>请启用脚本</p></noscript><template><p>模板</p></template><svg><title>图</title><text>图中字</text></svg>
</body></html>"#;
    let read = html(page);
    assert_eq!(read.kind, Kind::Web);
    assert_eq!(read.title.as_deref(), Some("春日 & 河流"));
    assert_eq!(
        headings(&read),
        [
            (Some(1), "第一章　春"),
            (None, "她推开窗。风从河上吹来，带着潮湿的气味！"),
            (None, "外层"),
            (None, "内层文字"),
            (None, "收尾"),
            (None, "第一项"),
            (None, "第二项"),
            (None, "第一行\n第二行"),
            (None, "换段之后"),
            (None, "保留\n换行"),
            (Some(3), "小节\u{a0}标题"),
            (None, "实体：中文 — © &unknown; <b>"),
            (None, "没有闭合的段落"),
        ]
    );
    let numbers =
        html("<p>&#0000000065;&#x000000004E2D;&#128;&#150;&#x9F;甲&#129;乙&#x8D;丙&#133;</p>");
    assert_eq!(texts(&numbers), ["A中€–Ÿ甲乙丙…"]);
    assert_eq!(
        texts(&html("<p>甲\u{1}乙\u{fffe}丙&#xD800;丁戊己庚辛壬</p>")),
        ["甲乙丙\u{fffd}丁戊己庚辛壬"]
    );
}

#[test]
fn hidden_web_text_is_listed_and_the_next_paragraph_still_shows() {
    let page = r#"<p>看得见</p><p hidden>藏一</p><div style="color: red; display:none !important"><p>藏二</p></div>
<p style="color: red">红字</p><p title="hidden">标题叫 hidden</p><span style="visibility: hidden">藏三</span>
<span style="font-size:0px">藏四</span><p>零宽&#x200B;字和&#x202E;方向&#xE0041;符</p>"#;
    let read = html(page);
    assert_eq!(
        texts(&read),
        ["看得见", "红字", "标题叫 hidden", "零宽字和方向符"]
    );
    assert_eq!(hidden(&read).concat(), "藏一藏二藏三藏四");
    for why in [Why::ZeroWidth, Why::BidiControl, Why::TagChar] {
        assert_eq!(
            read.removed.iter().filter(|r| r.why == why).count(),
            1,
            "{why:?}"
        );
    }
    assert_eq!(
        texts(&html("<html><p hidden>secret<p>visible one<p>visible two")),
        ["visible one", "visible two"]
    );
    assert_eq!(
        texts(&html(
            "<div><ul><li hidden>secret<li>visible</ul><p>after</p>"
        )),
        ["visible", "after"]
    );
    assert_eq!(
        texts(&html("<table><tr><td hidden>S10<td>visible</table>")),
        ["visible"]
    );
    assert_eq!(
        texts(&html("<table><tr hidden><td>S9<tr><td>visible</table>")),
        ["visible"]
    );
    assert_eq!(texts(&html("<div hidden><p>甲<p>乙</div><p>丙")), ["丙"]);
    assert_eq!(
        texts(&html("<p hidden><i>S<div>block after</div>")),
        ["block after"]
    );
    assert_eq!(
        texts(&html(
            "<ul><li>外<table><tr><td><li hidden>藏</td><td>格</td></tr></table></ul>"
        )),
        ["外", "格"]
    );
    assert_eq!(
        texts(&html(
            "<ul><li>外项<table><tr><td>格<li>格内项</td></tr></table></li></ul>"
        )),
        ["外项", "格", "格内项"]
    );
    assert_eq!(
        texts(&html("<p>可见<noscript><p>脚本说明</noscript>后文")),
        ["可见后文"]
    );
}

#[test]
fn standalone_html_fragments_and_in_document_styles_are_read_as_html() {
    assert_eq!(sniff(b"<main><pre>text</pre></main>"), Format::Html);
    assert_eq!(sniff(b"<pre>text</pre>"), Format::Html);
    assert_eq!(sniff(b"<mainland> plain text"), Format::Text);
    let page = r#"<main><div class="scene"><p class="hide">藏一</p>
<p data-state="closed">藏二</p><p class="show">正文</p></div>
<p id="quiet">藏三</p><style>
/* <p>不是正文</p> */ .scene > p.hide, p[data-state=closed] { display: none }
#quiet { opacity: 0 } .show { color: red }
</style></main>"#;
    let of = html(page);
    assert_eq!(of.kind, Kind::Web);
    assert_eq!(texts(&of), ["正文"]);
    assert_eq!(hidden(&of).concat(), "藏一藏二藏三");
}

#[test]
fn zip_sniffing_obeys_the_archive_entry_bound_even_for_unknown_packages() {
    let bytes = zip(&[("a.txt", b"a"), ("b.txt", b"b")]);
    assert_eq!(
        refusal(&bytes, &small(|l| l.entries = 1)),
        Some(Reason::TooLarge)
    );
}

#[test]
fn line_breaks_part_paragraphs_and_a_long_run_of_them_stays_quick() {
    assert_eq!(
        texts(&html(
            "<html><body>第一段<br>第二段<br />第三段</body></html>"
        )),
        ["第一段", "第二段", "第三段"]
    );
    assert_eq!(
        texts(&html("<div><span>甲</span><br>乙<br><br><br>丙</div>")),
        ["甲", "乙", "丙"]
    );
    assert_eq!(
        texts(&html(
            "<p>一行<br>二行<br><br>新段</p><ul><li>项<br>续</li></ul>"
        )),
        ["一行\n二行", "新段", "项\n续"]
    );
    let breaks = "<br> \n".repeat(200_000);
    assert_eq!(texts(&html(&format!("<p>{breaks}x</p>"))), ["x"]);
    let deep = format!(
        "<ul>{}{}字</ul>",
        "<span>".repeat(120),
        "<li></li>".repeat(20_000)
    );
    assert_eq!(texts(&html(&deep)), ["字"]);
}

#[test]
fn a_web_page_in_another_encoding_is_read_as_it_says_and_never_with_question_marks() {
    let mut gbk = b"<html><head><meta http-equiv=\"Content-Type\" content=\"text/html; charset=gbk\"></head><body><p>".to_vec();
    gbk.extend([0xd6, 0xd0, 0xce, 0xc4]);
    gbk.extend(b"</p></body></html>");
    assert_eq!(texts(&read(&gbk)), ["中文"]);
    // 不声明编码、又不是 UTF-8：照国标解。
    let mut bare = b"<p>".to_vec();
    bare.extend([0xd6, 0xd0, 0xce, 0xc4]);
    assert_eq!(texts(&read(&bare)), ["中文"]);
    assert_eq!(
        texts(&html("\u{feff}<meta charset=\"gbk\"><p>中文</p>")),
        ["中文"]
    );
    assert_eq!(
        refusal(b"<p>\xff\xfe\xfd", &Limits::default()),
        Some(Reason::Garbled)
    );
    assert_eq!(
        no("<meta charset=\"x-no-such-charset\"><p>字</p>"),
        Some(Reason::Garbled)
    );
}

#[test]
fn a_web_page_that_declares_entities_or_crosses_a_bound_is_refused() {
    assert_eq!(
        no(
            "<!DOCTYPE html [<!ENTITY xxe SYSTEM \"file:///etc/hosts\">]><html><body><p>&xxe;</p></body></html>"
        ),
        Some(Reason::Damaged)
    );
    assert_eq!(
        no("<html><!ENTITY a \"b\"><body><p>字</p></body></html>"),
        Some(Reason::Damaged)
    );
    let named = "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.1//EN\" \"http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd\"><html><body><p>字&xxe;</p></body></html>";
    assert_eq!(texts(&html(named)), ["字&xxe;"]);
    let limits = Limits::default();
    let nested = |depth: usize| {
        format!(
            "<html><body>{}字{}</body></html>",
            "<span>".repeat(depth),
            "</span>".repeat(depth)
        )
    };
    assert_eq!(no(&nested(limits.depth - 2)), None);
    assert_eq!(no(&nested(limits.depth - 1)), Some(Reason::TooLarge));
    assert_eq!(
        no(&format!(
            "<p title=\"{}\">字</p>",
            "a".repeat(limits.markup_bytes)
        )),
        Some(Reason::TooLarge)
    );
    assert_eq!(
        no(&format!(
            "<!DOCTYPE {}><p>字</p>",
            "x".repeat(limits.markup_bytes)
        )),
        Some(Reason::TooLarge)
    );
    let five = small(|l| l.characters = 4);
    assert_eq!(
        refusal("<p>一二三四五</p>".as_bytes(), &five),
        Some(Reason::TooLarge)
    );
    assert_eq!(refusal("<p>一二三四</p>".as_bytes(), &five), None);
    assert_eq!(
        refusal("<p hidden>一二三四五</p><p>六</p>".as_bytes(), &five),
        Some(Reason::TooLarge)
    );
    assert_eq!(
        refusal(
            "<p>一</p><p>二</p><p>三</p>".as_bytes(),
            &small(|l| l.paragraphs = 2)
        ),
        Some(Reason::TooLarge)
    );
    assert_eq!(
        no("<html><body><script>var a = \"<p>字</p>\";</script>   </body></html>"),
        Some(Reason::Empty)
    );
}

// ---- 压缩包 -------------------------------------------------------------------------------------------------------

const CONTAINER: &str = r#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;

const OPF: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>  合成 的
 样书 </dc:title></metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="c1" href="text/ch%201.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="text/ch2.xhtml#start" media-type="application/xhtml+xml"/>
<item id="again" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
<item id="css" href="style.css" media-type="text/css"/>
</manifest>
<spine><itemref idref="nav"/><itemref idref="c2"/><itemref idref="c1"/><itemref idref="again"/><itemref idref="c2"/><itemref idref="missing"/><itemref idref="css"/></spine>
</package>"#;

fn chapter(body: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.1//EN\" \"x.dtd\">\n<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\"><head><title>章</title></head><body>{body}</body></html>"
    )
}

/// 一本小书；`more` 里同名的替换，新的添上。
fn epub(more: &[(&str, &[u8])]) -> Vec<u8> {
    let nav = chapter(
        r##"<nav epub:type="toc"><ol><li>目录不读</li></ol></nav><nav epub:type="page-list"><ol><li><a href="text/ch2.xhtml#p7">7</a></li><li><a href="text/ch%201.xhtml#p9">9</a></li></ol></nav>"##,
    );
    let one = chapter(
        "<h2>第二章</h2><p id=\"p9\">后面的一章，放在书脊第二位。</p><p><![CDATA[a & b < c]]></p>",
    );
    let two = chapter(
        "<h1 id=\"p7\">第一章</h1><section><p>书脊里的第一章。</p><span epub:type=\"pagebreak\" title=\"8\"/><p>第二段<br/>换行</p><aside epub:type=\"footnote\"><p>脚注单独成段。</p></aside></section>",
    );
    let mut entries: Vec<(&str, &[u8])> = vec![
        ("mimetype", b"application/epub+zip"),
        ("META-INF/container.xml", CONTAINER.as_bytes()),
        ("OEBPS/content.opf", OPF.as_bytes()),
        ("OEBPS/nav.xhtml", nav.as_bytes()),
        ("OEBPS/text/ch 1.xhtml", one.as_bytes()),
        ("OEBPS/text/ch2.xhtml", two.as_bytes()),
        ("OEBPS/style.css", b"p { margin: 0 }"),
    ];
    for &(name, data) in more {
        match entries.iter_mut().find(|e| e.0 == name) {
            Some(entry) => entry.1 = data,
            None => entries.push((name, data)),
        }
    }
    zip(&entries)
}

#[test]
fn an_epub_reads_its_chapters_in_spine_order_with_the_printed_pages() {
    let read = read(&epub(&[]));
    assert_eq!(read.kind, Kind::Epub);
    assert_eq!(read.title.as_deref(), Some("合成 的 样书"));
    assert_eq!(
        headings(&read),
        [
            (Some(1), "第一章"),
            (None, "书脊里的第一章。"),
            (None, "第二段\n换行"),
            (None, "脚注单独成段。"),
            (Some(2), "第二章"),
            (None, "后面的一章，放在书脊第二位。"),
            (None, "a & b < c"),
        ]
    );
    let printed: Vec<_> = read
        .paragraphs
        .iter()
        .map(|p| p.printed.as_deref())
        .collect();
    assert_eq!(
        printed,
        [
            Some("7"),
            Some("7"),
            Some("8"),
            Some("8"),
            Some("8"),
            Some("9"),
            Some("9")
        ]
    );
    assert!(read.paragraphs[3].footnote && !read.paragraphs[2].footnote);
    let span = read.span(4, 9).unwrap();
    assert_eq!(span.printed.as_deref(), Some("7"));
    assert_eq!(
        read.fetch(&span),
        Some(read.body().chars().skip(4).take(5).collect())
    );
}

#[test]
fn an_epub_uses_local_stylesheets_to_keep_hidden_text_out_of_the_body() {
    let source = chapter(
        "<link rel='stylesheet' href='../style.css'/><p class='hide'>藏起来</p><p>看得见</p>",
    );
    let bytes = epub(&[
        ("OEBPS/text/ch2.xhtml", source.as_bytes()),
        ("OEBPS/style.css", b".hide { visibility: hidden }"),
    ]);
    let of = read(&bytes);
    assert_eq!(texts(&of)[0], "看得见");
    assert!(!of.body().contains("藏起来"));
    assert_eq!(hidden(&of), ["藏起来"]);
}

#[test]
fn an_epub_with_drm_or_encryption_is_refused_and_font_obfuscation_passes() {
    let limits = Limits::default();
    for part in ["META-INF/rights.xml", "META-INF/sinf.xml"] {
        assert_eq!(
            refusal(&epub(&[(part, b"<x/>")]), &limits),
            Some(Reason::Encrypted)
        );
    }
    let encryption = |algorithm: &str| {
        format!(
            "<encryption xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\" xmlns:enc=\"http://www.w3.org/2001/04/xmlenc#\"><enc:EncryptedData><enc:EncryptionMethod Algorithm=\"{algorithm}\"/></enc:EncryptedData></encryption>"
        )
    };
    let locked = encryption("http://www.w3.org/2001/04/xmlenc#aes128-cbc");
    assert_eq!(
        refusal(
            &epub(&[("META-INF/encryption.xml", locked.as_bytes())]),
            &limits
        ),
        Some(Reason::Encrypted)
    );
    let fonts = encryption("http://www.idpf.org/2008/embedding");
    assert_eq!(
        refusal(
            &epub(&[("META-INF/encryption.xml", fonts.as_bytes())]),
            &limits
        ),
        None
    );
    let mut flagged = epub(&[]);
    let at = flagged.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
    flagged[at + 8] |= 1;
    assert_eq!(refusal(&flagged, &limits), Some(Reason::Encrypted));
}

#[test]
fn an_epub_that_declares_entities_is_refused_before_anything_expands() {
    let limits = Limits::default();
    let xxe = "<!DOCTYPE html [<!ENTITY xxe SYSTEM \"file:///C:/Windows/win.ini\">]><html><body><p>&xxe;</p></body></html>";
    assert_eq!(
        refusal(&epub(&[("OEBPS/text/ch2.xhtml", xxe.as_bytes())]), &limits),
        Some(Reason::Damaged)
    );
    let package = OPF.replace("<package", "<!DOCTYPE package [<!ENTITY t \"x\">]><package");
    assert_eq!(
        refusal(&epub(&[("OEBPS/content.opf", package.as_bytes())]), &limits),
        Some(Reason::Damaged)
    );
    let laughs = "<?xml version=\"1.0\"?><!DOCTYPE lolz [<!ENTITY lol \"lol\"><!ENTITY lol2 \"&lol;&lol;\">]><container>&lol2;</container>";
    assert_eq!(
        refusal(
            &epub(&[("META-INF/container.xml", laughs.as_bytes())]),
            &limits
        ),
        Some(Reason::Damaged)
    );
}

/// 把目录里某个名字记的解开大小改掉。
fn claiming(mut archive: Vec<u8>, name: &str, size: u32) -> Vec<u8> {
    for at in 0..archive.len() - 46 {
        let (signature, field, named) = match &archive[at..at + 4] {
            b"PK\x01\x02" => (true, at + 24, at + 46),
            b"PK\x03\x04" => (true, at + 22, at + 30),
            _ => (false, 0, 0),
        };
        if signature && archive[named..].starts_with(name.as_bytes()) {
            archive[field..field + 4].copy_from_slice(&size.to_le_bytes());
        }
    }
    archive
}

/// 尾部记录里的条目数改掉。
fn counting(mut archive: Vec<u8>, count: u16) -> Vec<u8> {
    let end = archive
        .windows(4)
        .rposition(|w| w == b"PK\x05\x06")
        .unwrap();
    archive[end + 8..end + 10].copy_from_slice(&count.to_le_bytes());
    archive[end + 10..end + 12].copy_from_slice(&count.to_le_bytes());
    archive
}

#[test]
fn bombs_lies_and_names_that_leave_the_archive_are_refused() {
    let zeros = vec![0u8; 2 * 1024 * 1024];
    let bomb = epub(&[("OEBPS/images/bomb.png", &zeros)]);
    let too_large = Some(Reason::TooLarge);
    assert_eq!(
        refusal(&bomb, &small(|l| l.entry_bytes = 1 << 20)),
        too_large
    );
    assert_eq!(
        refusal(&bomb, &small(|l| l.expanded_bytes = 1 << 20)),
        too_large
    );
    assert_eq!(refusal(&bomb, &small(|l| l.ratio = 10)), too_large);
    assert_eq!(refusal(&bomb, &Limits::default()), None);
    let lying = claiming(bomb.clone(), "OEBPS/images/bomb.png", 1_000);
    let got = refusal(&lying, &small(|l| l.entry_bytes = 1 << 20));
    assert!(
        matches!(got, Some(Reason::TooLarge | Reason::Damaged)),
        "{got:?}"
    );
    let claims = claiming(epub(&[]), "OEBPS/style.css", 2 << 20);
    assert_eq!(
        refusal(&claims, &small(|l| l.entry_bytes = 1 << 20)),
        too_large
    );
    assert_eq!(refusal(&epub(&[]), &small(|l| l.entries = 5)), too_large);
    let damaged = Some(Reason::Damaged);
    let limits = Limits::default();
    // 目录记的条目比实际少、比实际多，都不照着读一半。
    assert_eq!(refusal(&counting(epub(&[]), 3), &limits), damaged);
    assert_eq!(
        refusal(&counting(epub(&[]), 20), &small(|l| l.entries = 10)),
        too_large
    );
    let deep = chapter(&format!(
        "{}深{}",
        "<div>".repeat(130),
        "</div>".repeat(130)
    ));
    assert_eq!(
        refusal(&epub(&[("OEBPS/text/ch2.xhtml", deep.as_bytes())]), &limits),
        too_large
    );
    let package = OPF.replace(
        "<metadata",
        &format!("{}{}<metadata", "<x>".repeat(130), "</x>".repeat(130)),
    );
    assert_eq!(
        refusal(&epub(&[("OEBPS/content.opf", package.as_bytes())]), &limits),
        too_large
    );
    for name in [
        "../outside.xhtml",
        "/absolute.xhtml",
        "OEBPS\\back.xhtml",
        "OEBPS/../../up.xhtml",
        "OEBPS/./content.opf",
    ] {
        assert_eq!(
            refusal(&epub(&[(name, b"<p>x</p>")]), &limits),
            damaged,
            "{name}"
        );
    }
    let lost = CONTAINER.replace("OEBPS/content.opf", "OEBPS/missing.opf");
    assert_eq!(
        refusal(
            &epub(&[("META-INF/container.xml", lost.as_bytes())]),
            &limits
        ),
        damaged
    );
    assert_eq!(refusal(b"PK\x03\x04 not an archive", &limits), damaged);
    let whole = epub(&[]);
    assert_eq!(refusal(&whole[..whole.len() / 2], &limits), damaged);
}

const SPACES: &str = r#"xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/""#;

fn odt_with(content: &str, more: &[(&str, &[u8])]) -> Vec<u8> {
    let meta = format!(
        "<office:document-meta {SPACES}><office:meta><dc:title>开放文档</dc:title></office:meta></office:document-meta>"
    );
    let mut entries: Vec<(&str, &[u8])> = vec![
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        ("content.xml", content.as_bytes()),
        ("meta.xml", meta.as_bytes()),
    ];
    entries.extend_from_slice(more);
    zip(&entries)
}

fn content(styles: &str, body: &str) -> String {
    format!(
        "<?xml version=\"1.0\"?><office:document-content {SPACES}><office:automatic-styles>{styles}</office:automatic-styles><office:body><office:text>{body}</office:text></office:body></office:document-content>"
    )
}

fn odt(body: &str) -> Vec<u8> {
    odt_with(&content("<text:p>样式里的字不读</text:p>", body), &[])
}

#[test]
fn an_odt_reads_headings_and_paragraphs_and_not_notes_comments_or_frames() {
    let body = "<text:h text:outline-level=\"2\">第一节</text:h>\
<text:p>她<text:span>推开</text:span>窗。<text:s text:c=\"3\"/>风<text:tab/>来了<text:line-break/>第二行<text:note><text:note-body><text:p>脚注不读</text:p></text:note-body></text:note></text:p>\
<text:p><office:annotation><text:p>批注不读</text:p></office:annotation>正文<draw:frame><draw:text-box><text:p>框里不读</text:p></draw:text-box></draw:frame>继续</text:p>\
<text:list><text:list-item><text:p>列表一</text:p></text:list-item></text:list>\
<table:table><table:table-row><table:table-cell><text:p>单元格</text:p></table:table-cell></table:table-row></table:table>\
<text:tracked-changes><text:changed-region><text:deletion><text:p>删掉的</text:p></text:deletion></text:changed-region></text:tracked-changes>\
<text:h text:outline-level=\"9\">深标题</text:h><text:p>   </text:p>";
    let read = read(&odt(body));
    assert_eq!(
        (read.kind, read.title.as_deref()),
        (Kind::Word, Some("开放文档"))
    );
    assert_eq!(
        headings(&read),
        [
            (Some(2), "第一节"),
            (None, "她推开窗。   风\t来了\n第二行"),
            (None, "正文继续"),
            (None, "列表一"),
            (None, "单元格"),
            (Some(6), "深标题"),
        ]
    );
}

#[test]
fn hidden_odt_text_by_field_section_or_style_is_listed() {
    let styles = "<style:style style:name=\"T1\" style:family=\"text\"><style:text-properties text:display=\"none\"/></style:style>\
<style:style style:name=\"T2\" style:family=\"text\" style:parent-style-name=\"Hidden\"/>\
<style:style style:name=\"T3\" style:family=\"text\" style:parent-style-name=\"Hidden\"><style:text-properties text:display=\"true\"/></style:style>\
<style:style style:name=\"P1\" style:family=\"paragraph\"><style:text-properties text:display=\"none\"/></style:style>\
<style:style style:name=\"L1\" style:family=\"text\" style:parent-style-name=\"L2\"/><style:style style:name=\"L2\" style:family=\"text\" style:parent-style-name=\"L1\"/>";
    let common = format!(
        "<office:document-styles {SPACES}><office:styles><style:style style:name=\"Hidden\" style:family=\"text\"><style:text-properties text:display=\"none\"/></style:style></office:styles></office:document-styles>"
    );
    let body = "<text:p>可见<text:span text:style-name=\"T1\">隐一</text:span><text:span text:style-name=\"T2\">隐二</text:span><text:span text:style-name=\"T3\">显三</text:span><text:span text:style-name=\"L1\">环</text:span><text:hidden-text text:string-value=\"域里藏\"/>的字</text:p>\
<text:p text:style-name=\"P1\">整段藏样式</text:p>\
<text:p><text:hidden-paragraph text:is-hidden=\"true\"/>整段藏起来</text:p>\
<text:p><text:hidden-paragraph text:is-hidden=\"false\"/>这段显示</text:p>\
<text:p><text:hidden-paragraph/>没记录就显示</text:p>\
<text:section text:display=\"none\"><text:p>节藏起来</text:p></text:section>\
<text:section><text:p>节显示</text:p></text:section>";
    let read = read(&odt_with(
        &content(styles, body),
        &[("styles.xml", common.as_bytes())],
    ));
    assert_eq!(
        texts(&read),
        ["可见显三环的字", "这段显示", "没记录就显示", "节显示"]
    );
    let hidden = hidden(&read).concat();
    for text in [
        "隐一",
        "隐二",
        "域里藏",
        "整段藏样式",
        "整段藏起来",
        "节藏起来",
    ] {
        assert!(hidden.contains(text), "{text}：{hidden}");
    }
}

#[test]
fn an_odt_with_a_password_a_dtd_or_no_content_is_refused() {
    let limits = Limits::default();
    let manifest = "<manifest:manifest xmlns:manifest=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\"><manifest:file-entry><manifest:encryption-data/></manifest:file-entry></manifest:manifest>";
    let locked = odt_with(
        &content("", "<text:p>字</text:p>"),
        &[("META-INF/manifest.xml", manifest.as_bytes())],
    );
    assert_eq!(refusal(&locked, &limits), Some(Reason::Encrypted));
    for declaration in [
        "<!DOCTYPE d [<!ENTITY x SYSTEM \"file:///etc/passwd\">]>",
        "<!ENTITY x \"y\">",
    ] {
        let declared = content("", "<text:p>字</text:p>").replace(
            "<office:document-content",
            &format!("{declaration}<office:document-content"),
        );
        assert_eq!(
            refusal(&odt_with(&declared, &[]), &limits),
            Some(Reason::Damaged)
        );
    }
    // document-content、body、text、p 占四层。
    let spans = |n: usize| {
        odt(&format!(
            "<text:p>{}浅{}</text:p>",
            "<text:span>".repeat(n),
            "</text:span>".repeat(n)
        ))
    };
    assert_eq!(refusal(&spans(limits.depth - 4), &limits), None);
    assert_eq!(
        refusal(&spans(limits.depth - 3), &limits),
        Some(Reason::TooLarge)
    );
    let empty = zip(&[("mimetype", b"application/vnd.oasis.opendocument.text")]);
    assert_eq!(refusal(&empty, &limits), Some(Reason::Damaged));
    assert_eq!(
        refusal(&odt("<text:p>  </text:p>"), &limits),
        Some(Reason::Empty)
    );
    assert_eq!(
        refusal(
            &odt(&format!("<text:p>{}</text:p>", "字".repeat(20))),
            &small(|l| l.characters = 10)
        ),
        Some(Reason::TooLarge)
    );
    assert_eq!(
        refusal(&odt("<text:p>unclosed"), &limits),
        Some(Reason::Damaged)
    );
}

#[test]
fn rtf_reads_unicode_and_code_page_text_and_lists_what_is_hidden() {
    let rtf = r"{\rtf1\ansi\ansicpg1252\deff0
{\fonttbl{\f0\fswiss\fcharset0 Arial;}{\f1\fnil\fcharset134 \'cb\'ce\'cc\'e5;}}
{\colortbl;\red0\green0\blue0;}
{\stylesheet{\s1 heading 1;}}
{\info{\title \u21512?\u25104? Title}{\author Someone}}
{\*\generator Synthetic;}
\pard\s1\outlinelevel0\f1 \'b5\'da\'d2\'bb\'d5\'c2\par
\pard\plain\f0\uc1 \u22905?\u25512?\u24320?\u31383?\u12290? Caf\'e9 \{braces\} \\ back\line second line\par
{\uc2 \u20013\'d6\'d0\u25991\'ce\'c4}{\v hidden text}\par
{\field{\*\fldinst HYPERLINK http}{\fldrslt link text}}\tab after\par
{\footnote footnote text}{\header header text}{\pict\wmetafile8 0102}{\*\unknowndest skipped}\par
\u-10179?\u-8704?\par
{\upr{ansi version}{\*\ud{unicode version}}}\par
\bin3 {\}x tail\par
\cell a\cell b\row
\'b5\'da\par}trailing after the document";
    let got = read(rtf.as_bytes());
    assert_eq!(
        (got.kind, got.title.as_deref()),
        (Kind::Word, Some("合成 Title"))
    );
    assert_eq!(
        headings(&got),
        [
            (Some(1), "第一章"),
            (None, "她推开窗。 Café {braces} \\ back\nsecond line"),
            (None, "中文"),
            (None, "link text\tafter"),
            (None, "\u{1f600}"),
            (None, "unicode version"),
            (None, "x tail"),
            (None, "a\tb"),
            (None, "µÚ"),
        ]
    );
    assert_eq!(hidden(&got), ["hidden text"]);
    let paged = r"{\rtf1\ansi\ansicpg936{\fonttbl{\f0\fnil SimSun;}}\f0 \'d6\'d0\'ce\'c4\'a3\'ac\'ba\'c3\'a1\'a3\par}";
    assert_eq!(texts(&read(paged.as_bytes())), ["中文，好。"]);
    let mut raw = b"{\\rtf1\\ansi\\ansicpg936 ".to_vec();
    raw.extend(b"\xd6\xd0\\par}");
    assert_eq!(texts(&read(&raw)), ["中"]);
    let tracked = r"{\rtf1\ansi\ansicpg65001 正文{\header {\*\ud{页眉密文}}}{\footnote {\*\ud{脚注密文}}}{\field{\*\fldinst {\*\ud{域代码密文}}}{\fldrslt 域结果}}{\upr{旧}{乙 {\*\ud{嵌套密文}}}{\*\ud{新}}}\par 甲{\deleted 删掉的}乙\deleted 也删\deleted0 丙{\deleted\plain 回来了}\par}";
    assert_eq!(
        texts(&read(tracked.as_bytes())),
        ["正文域结果新", "甲乙丙回来了"]
    );
}

#[test]
fn a_bad_rtf_is_refused() {
    let limits = Limits::default();
    let no = |text: &str| refusal(text.as_bytes(), &limits);
    assert_eq!(
        no(r"{\rtf1\ansi\ansicpg99999 \'d6\'d0\par}"),
        Some(Reason::Unsupported)
    );
    let nested = |n: usize| format!("{{\\rtf1 {}深{}\\par}}", "{".repeat(n), "}".repeat(n));
    assert_eq!(no(&nested(limits.depth - 1)), None);
    assert_eq!(no(&nested(limits.depth)), Some(Reason::TooLarge));
    assert_eq!(no(r"{\rtf1 \bin999 abc}"), Some(Reason::Damaged));
    assert_eq!(
        no(&format!("{{\\rtf1 \\{} x}}", "a".repeat(40))),
        Some(Reason::Damaged)
    );
    assert_eq!(
        no(r"{\rtf1{\fonttbl{\f0 Arial;}}{\info{\title only a title}}}"),
        Some(Reason::Empty)
    );
    // 代码页里解不出的字节不拿问号充数。
    assert_eq!(
        no(r"{\rtf1\ansi\ansicpg936 \'ff\'ff\'ff\'ff\par}"),
        Some(Reason::Garbled)
    );
}

#[test]
fn plain_text_and_markdown_keep_every_character() {
    let text = "# 第一章\n第一行\r\n第二行\n\n\n另一段　有全角空格\n## 小节 ##\n正文";
    let read = read(text.as_bytes());
    assert_eq!(read.kind, Kind::Text);
    assert_eq!(
        headings(&read),
        [
            (Some(1), "# 第一章"),
            (None, "第一行\n第二行"),
            (None, "另一段　有全角空格"),
            (Some(2), "## 小节 ##"),
            (None, "正文"),
        ]
    );
}

#[test]
fn text_is_decoded_by_mark_then_utf8_then_the_national_standard() {
    let limits = Limits::default();
    let zhong = [0xd6, 0xd0, 0xce, 0xc4];
    assert_eq!(texts(&read(&zhong)), ["中文"]);
    let mut wide = vec![0xff, 0xfe];
    wide.extend("中文".encode_utf16().flat_map(u16::to_le_bytes));
    assert_eq!(texts(&read(&wide)), ["中文"]);
    // 国标里解不通的那一行单独列出，别的照读。
    let mut mixed = Vec::new();
    for _ in 0..8 {
        mixed.extend(zhong);
        mixed.push(b'\n');
    }
    mixed.extend([0xff, 0xff, b'\n']);
    mixed.extend(zhong);
    let read = read(&mixed);
    assert_eq!(read.paragraphs.len(), 2);
    assert!(!read.body().contains('?') && !read.body().contains('\u{fffd}'));
    let bad: Vec<_> = read
        .removed
        .iter()
        .filter(|r| r.why == Why::Garbled)
        .collect();
    assert_eq!((bad.len(), bad[0].paragraph), (1, Some(1)));
    assert_eq!(
        refusal(&[0xff, 0xff, 0xff, 0x0a, 0xff], &limits),
        Some(Reason::Garbled)
    );
    assert_eq!(
        refusal("\u{e001}\u{e002}正文".as_bytes(), &limits),
        Some(Reason::Garbled)
    );
    assert_eq!(refusal(b"", &limits), Some(Reason::Empty));
    assert_eq!(refusal(b"  \n\n ", &limits), Some(Reason::Empty));
    assert_eq!(
        refusal(&[0x89, b'P', b'N', b'G', 0, 0, 1], &limits),
        Some(Reason::Unsupported)
    );
}

#[test]
fn the_format_is_told_from_the_content() {
    assert_eq!(sniff(b"%PDF-1.7"), Format::Pdf);
    assert_eq!(sniff(b"{\\rtf1 x}"), Format::Rtf);
    assert_eq!(sniff(&epub(&[])), Format::Epub);
    assert_eq!(sniff(&odt("")), Format::Odt);
    assert_eq!(
        sniff(b"<?xml version=\"1.0\"?><!-- a --><html>"),
        Format::Html
    );
    assert_eq!(sniff("正文里提到 <html> 的纯文字".as_bytes()), Format::Text);
    let docx = zip(&[("word/document.xml", b"<w/>")]);
    assert_eq!(sniff(&docx), Format::Word);
    assert_eq!(
        refusal(&docx, &Limits::default()),
        Some(Reason::Unsupported)
    );
    assert_eq!(sniff(&zip(&[("a.txt", b"x")])), Format::Unknown);
}

#[test]
fn paragraphs_handed_over_by_the_word_reader_are_screened_the_same() {
    let limits = Limits::default();
    let read = from_paragraphs(
        Kind::Word,
        Some("题目"),
        &[
            (Some(1), "第一章"),
            (None, "正\u{200b}文\n下一行"),
            (None, "  "),
        ],
        &limits,
    )
    .unwrap();
    assert_eq!(
        headings(&read),
        [(Some(1), "第一章"), (None, "正文\n下一行")]
    );
    assert_eq!(
        (read.kind, read.kind.code(), read.title.as_deref()),
        (Kind::Word, "word", Some("题目"))
    );
    assert_eq!(read.removed[0].why, Why::ZeroWidth);
    let none = from_paragraphs(Kind::Pasted, None, &[], &limits).unwrap_err();
    assert_eq!(none.reason.code(), "empty");
    assert_eq!(
        extract(&[b'a'; 11], &small(|l| l.file_bytes = 10))
            .unwrap_err()
            .reason
            .code(),
        "too_large"
    );
}
