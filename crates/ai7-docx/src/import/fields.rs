//! 有的域不存显示结果，看得见的字写在指令里：拼音指南、带圈字符（`EQ`）和插入的符号。
//! 旧版 .doc 里尤其常见。不从指令里取出来，正文就少了字。

use crate::model::ImportWhat;

/// Word 里显示一个序号、文件里却没有存那几个字的域。算不出来，要告诉编辑。
pub(super) fn counts(instruction: &str) -> bool {
    let name = instruction.split_whitespace().next().unwrap_or_default();
    ["AUTONUM", "AUTONUMLGL", "AUTONUMOUT", "LISTNUM"]
        .iter()
        .any(|one| name.eq_ignore_ascii_case(one))
}

/// 这条指令显示出什么，算哪一类。不显示东西的没有。
pub(super) fn drawn(instruction: &str) -> Option<(String, ImportWhat)> {
    let instruction = instruction.trim();
    let (name, rest) = instruction
        .split_once(char::is_whitespace)
        .unwrap_or((instruction, ""));
    match name.to_ascii_uppercase().as_str() {
        "EQ" => Some(equation(rest)),
        "SYMBOL" => {
            let code = rest.split_whitespace().next()?;
            let code = match code.strip_prefix("0x").or_else(|| code.strip_prefix("0X")) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => code.parse().ok()?,
            };
            Some((char::from_u32(code)?.to_string(), ImportWhat::Fields))
        }
        "FORMCHECKBOX" => Some(("☐".to_string(), ImportWhat::Fields)),
        _ => None,
    }
}

/// 公式域里写着的字：开关和括号不算；拼音指南的拼音不进正文，带圈字符只取里面的字。
fn equation(rest: &str) -> (String, ImportWhat) {
    let overlaid = rest.contains("\\o");
    let mut words = String::new();
    let mut what = ImportWhat::Formulas;
    let mut chars = rest.chars().peekable();
    while let Some(one) = chars.next() {
        match one {
            '\\' => {
                // `\,`、`\(` 这样的是字本身。
                if let Some(literal) = chars.next_if(|next| matches!(next, ',' | '(' | ')' | '\\'))
                {
                    words.push(literal);
                    continue;
                }
                if chars.next_if_eq(&'*').is_some() {
                    // 格式开关和它的参数。
                    while chars.next_if(|next| next.is_whitespace()).is_some() {}
                    let quoted = chars.next_if_eq(&'"').is_some();
                    while chars
                        .next_if(|&next| match quoted {
                            true => next != '"',
                            false => !next.is_whitespace(),
                        })
                        .is_some()
                    {}
                    chars.next_if_eq(&'"');
                    continue;
                }
                let mut command = String::new();
                while let Some(letter) = chars.next_if(char::is_ascii_alphabetic) {
                    command.push(letter);
                }
                while chars
                    .next_if(|next| next.is_ascii_digit() || next.is_whitespace())
                    .is_some()
                {}
                // 叠排里往上提的那一组是注音。
                if overlaid && command == "up" {
                    what = ImportWhat::Ruby;
                    let mut depth = 0;
                    for next in chars.by_ref() {
                        depth += match next {
                            '(' => 1,
                            ')' => -1,
                            _ => 0,
                        };
                        if depth == 0 && next == ')' {
                            break;
                        }
                    }
                }
            }
            '(' | ')' | ',' => {}
            '○' | '□' | '△' | '◇' if overlaid => {}
            one => words.push(one),
        }
    }
    (words.trim().to_string(), what)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_hidden_in_instructions() {
        let ruby = r#"EQ \* jc2 \* "Font:宋体" \* hps10 \o\ad(\s\up 9(bó),泊)"#;
        assert_eq!(drawn(ruby), Some(("泊".into(), ImportWhat::Ruby)));
        let circled = r" eq \o\ac(○,印) ";
        assert_eq!(drawn(circled), Some(("印".into(), ImportWhat::Formulas)));
        let fraction = r"EQ \f(a,b)";
        assert_eq!(drawn(fraction), Some(("ab".into(), ImportWhat::Formulas)));
        assert_eq!(
            drawn("SYMBOL 0x4E00 \\f 宋体"),
            Some(("一".into(), ImportWhat::Fields))
        );
        assert_eq!(drawn("PAGE \\* MERGEFORMAT"), None);
    }
}
