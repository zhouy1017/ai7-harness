//! 照档案从应答里取用量。档案没写明、应答里又缺的，就是“未知”，不填 0，也不猜。

use serde_json::Value;

use super::Format;
use crate::{
    profile::{Stated, Usage},
    send::Tokens,
};

/// `usage` 是应答里放用量的那一块。返回要记账的几项，和其中思考用掉的。
pub(super) fn count(rules: &Usage, format: Format, usage: &Value) -> (Tokens, Option<u64>) {
    let read = |stated: &Stated<Vec<String>>| {
        let terms: Vec<_> = stated.known()?.iter().map(String::as_str).collect();
        sum(&terms, format, usage)
    };
    let tokens = Tokens {
        input_total: whole_input(rules).and_then(|terms| sum(&terms, format, usage)),
        fresh: read(&rules.fresh),
        cache_read: read(&rules.cache_read),
        output: read(&rules.output),
        ..Tokens::default()
    };
    (tokens, read(&rules.thinking))
}

/// 新读的加上从缓存读的。一加一减的先消掉：总数是单独报的，没报缓存也知道总数。
fn whole_input(rules: &Usage) -> Option<Vec<&str>> {
    let mut terms: Vec<&str> = Vec::new();
    let all = [rules.fresh.known()?, rules.cache_read.known()?];
    for term in all.into_iter().flatten() {
        let opposite = terms.iter().position(|one| {
            one.strip_prefix('-') == Some(term) || term.strip_prefix('-') == Some(one)
        });
        match opposite {
            Some(at) => drop(terms.remove(at)),
            None => terms.push(term),
        }
    }
    Some(terms)
}

fn sum(terms: &[&str], format: Format, usage: &Value) -> Option<u64> {
    let mut total = 0i128;
    for (at, term) in terms.iter().enumerate() {
        let (sign, path) = match term.strip_prefix('-') {
            Some(path) => (-1, path),
            None => (1, *term),
        };
        let found = path.split('.').try_fold(usage, |at, name| at.get(name));
        match found.and_then(Value::as_u64) {
            Some(count) => total += sign * i128::from(count),
            // Gemini 不写值为 0 的字段：没思考、没用工具时，附加的那一项就不在。
            None if format == Format::Gemini && sign > 0 && at > 0 => {}
            None => return None,
        }
    }
    u64::try_from(total).ok()
}
