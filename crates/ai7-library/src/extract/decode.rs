//! 编码：带 BOM 的照 BOM；UTF-8 解得通就用 UTF-8；否则照国标解，解不通的算乱码，不拿问号充数。

use std::borrow::Cow;

use encoding_rs::{Encoding, GB18030, UTF_8, UTF_16BE, UTF_16LE};

use super::{Reason, Refused, Why, refused, sink::Sink};

fn strict<'a>(encoding: &'static Encoding, bytes: &'a [u8]) -> Option<Cow<'a, str>> {
    encoding.decode_without_bom_handling_and_without_replacement(bytes)
}

fn marked(bytes: &[u8]) -> Option<(&'static Encoding, &[u8])> {
    [
        (&[0xef, 0xbb, 0xbf][..], UTF_8),
        (&[0xff, 0xfe][..], UTF_16LE),
        (&[0xfe, 0xff][..], UTF_16BE),
    ]
    .into_iter()
    .find_map(|(mark, encoding)| Some((encoding, bytes.strip_prefix(mark)?)))
}

/// 带标记的文件（网页、XML 部件）。`declared` 是它自己写的编码名。
pub(super) fn markup(bytes: &[u8], declared: Option<&str>) -> Result<String, Refused> {
    let garbled = || refused(Reason::Garbled, "the text does not decode");
    if let Some((encoding, rest)) = marked(bytes) {
        return strict(encoding, rest)
            .map(Cow::into_owned)
            .ok_or_else(garbled);
    }
    if let Some(name) = declared {
        let encoding = Encoding::for_label(name.as_bytes()).ok_or_else(garbled)?;
        // 没有 BOM 又读得成文字的不会是 UTF-16；UTF-8 的声明可能是假的，照下面的顺序试。
        if ![UTF_8, UTF_16LE, UTF_16BE].contains(&encoding) {
            return strict(encoding, bytes)
                .map(Cow::into_owned)
                .ok_or_else(garbled);
        }
    }
    strict(UTF_8, bytes)
        .or_else(|| strict(GB18030, bytes))
        .map(Cow::into_owned)
        .ok_or_else(garbled)
}

/// 纯文字和 Markdown：空行分段，段里的换行照留。`#` 开头的行记作标题，记号本身不删。
pub(super) fn plain(bytes: &[u8], sink: &mut Sink) -> Result<(), Refused> {
    let whole = match marked(bytes) {
        Some((encoding, rest)) => Some(
            strict(encoding, rest)
                .ok_or_else(|| refused(Reason::Garbled, "the text does not decode"))?,
        ),
        None => strict(UTF_8, bytes),
    };
    match whole {
        Some(text) => {
            for line in text.split('\n') {
                add(line.trim_end_matches('\r'), sink)?;
            }
        }
        // 国标编码里换行不会是某个字的一半，可以一行一行解，坏的行单独列出。
        None => {
            for line in bytes.split(|&b| b == b'\n') {
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                match strict(GB18030, line) {
                    Some(text) => add(&text, sink)?,
                    None => {
                        sink.flush(None)?;
                        sink.unreadable += line.len();
                        sink.remove(Why::Garbled, String::new());
                    }
                }
            }
        }
    }
    Ok(())
}

fn add(line: &str, sink: &mut Sink) -> Result<(), Refused> {
    if line.trim().is_empty() {
        return sink.flush(None);
    }
    let marks = line.len() - line.trim_start_matches('#').len();
    let heading = (1..=6).contains(&marks) && line[marks..].starts_with(' ');
    if heading {
        sink.flush(None)?;
    }
    // 单独的 `\r` 也是换行。
    for (at, part) in line.split('\r').enumerate() {
        if at > 0 {
            sink.line_break();
        }
        sink.text(part)?;
    }
    if heading {
        sink.flush(Some(marks as u8))
    } else {
        sink.line_break();
        Ok(())
    }
}
