//! 返稿里的批注对回账上的批注。
//!
//! 依次看：编号和文字都同、短号加文字、文字加署名、已配对的段。每一步只认两边都只有对方一个的；
//! 几条一样的分不清就全列给编辑，不按先后硬配。

use std::collections::{HashMap, HashSet};

use ai7_docx::model::Comment;
use ai7_protocol::ids::{MarkId, ReplyId};

use super::{At, By, CommentFate, Why, carry::Carry};

/// 账上的一条批注。同一条导出过几次的，行都在一起。
struct Identity<'a> {
    mark: MarkId,
    reply: Option<ReplyId>,
    rows: Vec<&'a super::Row>,
}

impl Identity<'_> {
    fn key(&self) -> (MarkId, Option<ReplyId>) {
        (self.mark, self.reply)
    }
}

/// 批注末尾的短号，如“〔12〕”里的 12。
pub(super) fn code(text: &str) -> Option<&str> {
    let (_, code) = text.strip_suffix('〕')?.rsplit_once('〔')?;
    let number = !code.is_empty() && code.bytes().all(|one| one.is_ascii_digit());
    number.then_some(code)
}

fn identities<'a>(carry: &Carry<'a>) -> Vec<Identity<'a>> {
    let mut places = HashMap::new();
    let mut all: Vec<Identity<'a>> = Vec::new();
    for row in carry.draft.ledger {
        let (Some(mark), Some(_)) = (row.mark, &row.comment) else {
            continue;
        };
        let at = *places.entry((mark, row.reply)).or_insert_with(|| {
            all.push(Identity {
                mark,
                reply: row.reply,
                rows: Vec::new(),
            });
            all.len() - 1
        });
        all[at].rows.push(row);
    }
    all
}

pub(super) fn fates(carry: &Carry<'_>, digest: fn(&str) -> Vec<u8>) -> Vec<CommentFate> {
    let comments: &[Comment] = &carry.draft.document.comments;
    let anchors = &carry.draft.anchors;
    let ledger = identities(carry);

    let mut by_digest: HashMap<&[u8], Vec<usize>> = HashMap::new();
    let mut by_id: HashMap<String, Vec<usize>> = HashMap::new();
    let mut codes: HashSet<&str> = HashSet::new();
    for (at, one) in ledger.iter().enumerate() {
        for sent in one.rows.iter().filter_map(|row| row.comment.as_ref()) {
            codes.insert(&sent.code);
            let list = by_digest.entry(&sent.written.digest).or_default();
            if list.last() != Some(&at) {
                list.push(at);
            }
            let written = &sent.written;
            let ids = [
                written.number.map(|one| format!("n{one}")),
                written.para_id.as_ref().map(|one| format!("p{one}")),
                written.durable_id.as_ref().map(|one| format!("d{one}")),
            ];
            for id in ids.into_iter().flatten() {
                let list = by_id.entry(id).or_default();
                if list.last() != Some(&at) {
                    list.push(at);
                }
            }
        }
    }
    let sums: Vec<Vec<u8>> = comments.iter().map(|one| digest(&one.text)).collect();
    // 文字一样的账上批注。
    let alike: Vec<&[usize]> = sums
        .iter()
        .map(|sum| by_digest.get(sum.as_slice()).map_or(&[][..], |one| one))
        .collect();
    let conflicting: Vec<Vec<usize>> = comments
        .iter()
        .enumerate()
        .map(|(at, one)| {
            let exact = alike[at].iter().any(|&identity| {
                ledger[identity].rows.iter().any(|row| {
                    row.comment.as_ref().is_some_and(|sent| {
                        sent.written.digest == sums[at] && sent.written.same_id(one)
                    })
                })
            });
            let mut found = Vec::new();
            if !exact {
                let keys = [
                    one.id.parse::<u32>().ok().map(|one| format!("n{one}")),
                    one.para_id.as_ref().map(|one| format!("p{one}")),
                    one.durable_id.as_ref().map(|one| format!("d{one}")),
                ];
                for key in keys.into_iter().flatten() {
                    found.extend(by_id.get(&key).into_iter().flatten().copied());
                }
                found.sort_unstable();
                found.dedup();
            }
            found
        })
        .collect();

    let mut own: Vec<Option<(usize, By)>> = vec![None; comments.len()];
    let mut taken = vec![false; ledger.len()];
    for by in [
        By::IdAndText,
        By::CodeAndText,
        By::TextAndAuthor,
        By::Paragraph,
    ] {
        let fits = |comment: usize, identity: usize| {
            let one = &comments[comment];
            ledger[identity].rows.iter().any(|row| {
                let Some(sent) = &row.comment else {
                    return false;
                };
                let written = &sent.written;
                written.digest == sums[comment]
                    && match by {
                        By::IdAndText => written.same_id(one),
                        By::CodeAndText => code(&one.text) == Some(sent.code.as_str()),
                        By::TextAndAuthor => written.signed_by == one.author,
                        By::Paragraph => anchors[comment]
                            .is_some_and(|at| carry.follows_surely(row.paragraph, at.paragraph)),
                    }
            })
        };
        let mut waiting: HashMap<&[u8], usize> = HashMap::new();
        for comment in (0..comments.len()).filter(|&at| own[at].is_none()) {
            *waiting.entry(&sums[comment]).or_insert(0) += 1;
        }
        let mut candidates: Vec<Vec<usize>> = vec![Vec::new(); comments.len()];
        let mut claims = vec![0; ledger.len()];
        for comment in (0..comments.len()).filter(|&at| own[at].is_none()) {
            // 串号的原件不能认，但它和丢了锚点的一样，仍要占一份，
            // 否则拆段后同文的副本可能成了段里唯一的候选。
            let conflict = !conflicting[comment].is_empty();
            if by == By::Paragraph
                && (conflict || anchors[comment].is_none_or(|at| carry.unplaced(at.paragraph)))
            {
                for &identity in alike[comment] {
                    claims[identity] += 1;
                }
                continue;
            }
            if conflict {
                continue;
            }
            for &identity in alike[comment] {
                // 认走了的也算一个：不能因为别人先认走一条，剩下那条就成了唯一的。
                if fits(comment, identity) {
                    candidates[comment].push(identity);
                    claims[identity] += 1;
                }
            }
        }
        // 只凭文字认的两条：文字一样的批注在返稿里不止一条，就谁也不认，换署名也分不出抄来的。
        if matches!(by, By::CodeAndText | By::TextAndAuthor) {
            for (comment, found) in candidates.iter_mut().enumerate() {
                if waiting.get(sums[comment].as_slice()).copied().unwrap_or(0) > 1 {
                    found.clear();
                }
            }
        }
        for (comment, found) in candidates.iter().enumerate() {
            if let [identity] = found[..]
                && claims[identity] == 1
                && !taken[identity]
            {
                own[comment] = Some((identity, by));
                taken[identity] = true;
            }
        }
    }

    // 我们的批注锚在哪里。
    let mut places: HashMap<(usize, u32, u32), MarkId> = HashMap::new();
    for (comment, one) in own.iter().enumerate() {
        if let (Some((identity, _)), Some(at)) = (one, anchors[comment]) {
            places.entry(spot(at)).or_insert(ledger[*identity].mark);
        }
    }

    let mut fates: Vec<Option<CommentFate>> = vec![None; comments.len()];
    for (comment, one) in comments.iter().enumerate() {
        let at = anchors[comment];
        fates[comment] = if let Some((identity, by)) = own[comment] {
            let (mark, reply) = ledger[identity].key();
            Some(CommentFate::Own { mark, reply, by })
        } else if !conflicting[comment].is_empty() {
            Some(CommentFate::Unsettled {
                why: Why::TextChanged,
                candidates: conflicting[comment]
                    .iter()
                    .map(|&one| ledger[one].key())
                    .collect(),
                at,
            })
        } else if !alike[comment].is_empty() {
            let why = match alike[comment].iter().all(|&identity| taken[identity]) {
                true => Why::AlreadyTaken,
                false => Why::Ambiguous,
            };
            let candidates = alike[comment].iter().map(|&one| ledger[one].key());
            Some(CommentFate::Unsettled {
                why,
                candidates: candidates.collect(),
                at,
            })
        } else {
            let signed = one
                .author
                .as_ref()
                .is_some_and(|name| carry.draft.signers.contains(name));
            let looks = signed && code(&one.text).is_some_and(|code| codes.contains(code));
            looks.then(|| CommentFate::Unsettled {
                why: Why::LooksOurs,
                candidates: Vec::new(),
                at,
            })
        };
    }

    // 剩下的是作者写的：回复沿父批注认。
    for comment in 0..comments.len() {
        if fates[comment].is_some() {
            continue;
        }
        // 往上找到头一条有说法的；绕成圈的停下。
        let mut path = vec![comment];
        let mut top = comment;
        while let Some(parent) = comments[top].parent
            && parent < comments.len()
            && !path.contains(&parent)
        {
            top = parent;
            if fates[top].is_some() {
                break;
            }
            path.push(top);
        }
        if fates[top].is_none() {
            // 一串都是作者的话，头一条另看是不是回我们的。
            path.pop();
            let at = anchors[top];
            let near = at.and_then(|at| places.get(&spot(at)));
            fates[top] = Some(match near {
                Some(&mark) => CommentFate::Unsettled {
                    why: Why::MaybeReply,
                    candidates: vec![(mark, None)],
                    at,
                },
                None => CommentFate::New { at, reply_to: None },
            });
        }
        for &below in path.iter().rev() {
            let parent = comments[below].parent.unwrap_or(top);
            let at = anchors[below].or(anchors[top]);
            fates[below] = Some(match fates[parent].as_ref() {
                Some(CommentFate::Own { mark, .. } | CommentFate::Answer { mark, .. }) => {
                    CommentFate::Answer { mark: *mark, at }
                }
                Some(CommentFate::Unsettled { candidates, .. }) => CommentFate::Unsettled {
                    why: Why::ParentUnsettled,
                    candidates: candidates.clone(),
                    at,
                },
                _ => CommentFate::New {
                    at,
                    reply_to: Some(parent),
                },
            });
        }
    }
    fates
        .into_iter()
        .map(|one| one.expect("每条批注都有去处"))
        .collect()
}

fn spot(at: At) -> (usize, u32, u32) {
    (at.paragraph, at.range.start, at.range.end)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_number_in_the_last_brackets_is_a_code() {
        assert_eq!(code("请核实〔12〕"), Some("12"));
        for other in ["请核实", "见〔甲〕", "〔〕", "〔12〕以后"] {
            assert_eq!(code(other), None, "{other}");
        }
    }
}
