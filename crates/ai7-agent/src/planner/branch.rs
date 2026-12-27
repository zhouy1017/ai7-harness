//! 停滞的一支：哪几张单是一支，新单是不是接着它做。
//!
//! 接着做的，停滞数也接着，再没有进展就停；别的单都从自己的 0 数起。认多了，没有停滞过的单会跟着停，
//! 编辑要的报告写不出来；认少了，换个名字就从零再来，永远停不下来。

use ai7_protocol::{
    initial::stalled::REPLAN,
    work::{
        order::{GapWhy, OrderKey, Span},
        status::TaskState,
    },
};

use super::{
    Basis, Desk, Existing, Ref,
    desk::Stand,
    plan::{Job, inside, job_of, requests, same_job, touch},
};

impl Desk<'_> {
    /// 没有进展的：停滞过、没有做完，为它重排过、还没有做完，或者停下了。
    pub(super) fn spent(&self, old: &Existing) -> bool {
        let (status, stand) = (&old.status, self.stand(old));
        let retried = self.basis.retried.contains_key(&old.order.key);
        let stalled = status.stalled >= REPLAN && status.state != TaskState::Done;
        stalled || status.why == Some(GapWhy::NoProgress {}) || (retried && stand != Stand::Done)
    }

    /// 没有进展的一支，停在这一张。没做完的都有单接过去了的，看接过去的那几张。
    fn stuck(&self, old: &Existing) -> bool {
        let handed = || self.heirs(old).next().is_some() && self.left(old).is_empty();
        self.spent(old) && !handed()
    }

    /// 是不是这一支的：就是它，或者是它一路接下来的。
    fn in_branch(&self, old: &Existing, key: &OrderKey) -> bool {
        old.order.key == *key || self.before(&old.order.key).any(|one| one == key)
    }

    /// 它一路接下来的，停滞过的、没有停滞过的都在内。
    pub(super) fn before(&self, key: &OrderKey) -> impl Iterator<Item = &OrderKey> {
        let Basis { retried, taken, .. } = self.basis;
        let lists = [retried.get(key), taken.get(key)];
        lists.into_iter().flatten().flatten()
    }

    /// 这一支的几张。
    fn branch(&self, old: &Existing) -> impl Iterator<Item = &Existing> {
        let ours = |one: &&Existing| self.in_branch(old, &one.order.key);
        self.orders.iter().filter(ours)
    }

    /// 它停滞以后，接着它做的几张。
    fn heirs(&self, old: &Existing) -> impl Iterator<Item = &Existing> {
        let retried = &self.basis.retried;
        let mine = |one: &&Existing| {
            let before = retried.get(&one.order.key);
            before.is_some_and(|before| before.contains(&old.order.key))
        };
        self.orders.iter().filter(mine)
    }

    /// 它还有哪几处没有核过，也没有单接过去。不按段读的说不出，空着。
    fn left(&self, old: &Existing) -> Vec<Span> {
        let taken = self.heirs(old).flat_map(|one| &one.order.spans);
        let covered: Vec<_> = old.checked.iter().chain(taken).copied().collect();
        self.layout.minus(&old.order.spans, &covered)
    }

    /// 这一条说的是不是这一支的：它的缺口，它查出来的、接过的未决项。编辑的要求不归哪一支。
    fn theirs(&self, one: &Ref, old: &Existing) -> bool {
        match one {
            Ref::Request(_) => false,
            Ref::Gap(number) => self
                .gap(*number)
                .is_some_and(|gap| self.in_branch(old, &gap.order)),
            Ref::Question(number) => {
                let by = self.question(*number).and_then(|one| one.by.as_ref());
                let took = |key| {
                    let refs = self.basis.refs.get(key);
                    refs.is_some_and(|refs| refs.contains(one))
                };
                by.is_some_and(|by| self.in_branch(old, by))
                    || self.branch(old).any(|old| took(&old.order.key))
            }
        }
    }
}

/// 新单接着哪几张没有进展的做：接手了那一支没有做完的事。
///
/// 1. 写明补哪个缺口、答哪个未决项的，照写的认。
/// 2. 只写了编辑的要求的，三样都对得上才算：同一条要求，同一种活，碰得到那一支没有做完的地方。
/// 3. 照着没有停滞过的单排的不算：原来就排着、还没有开始的，和这次刚停放的。
///
/// 哪一种都要管的地方全在那一支里：比它大的（整本核对、报告）不是接手。
pub(super) fn continues(job: &Job<'_>, desk: &Desk<'_>) -> Vec<OrderKey> {
    let stuck: Vec<_> = desk.orders.iter().filter(|old| desk.stuck(old)).collect();
    let calm = calm(job, desk);
    let named = |old: &&Existing| job.refs.iter().any(|one| desk.theirs(one, old));
    let named = inside_of(job, stuck.iter().copied().filter(named).collect(), desk);
    if !named.is_empty() {
        // 照着原来就排着的再排，多写了一条的，还是它们。它们管到这一支外面去了的，就不是照着再排，
        // 是专挑了停滞的这一处。
        let branch: Vec<_> = named.iter().flat_map(|old| desk.branch(old)).collect();
        let untried: Vec<_> = calm
            .into_iter()
            .filter(|old| untried(job, old, desk))
            .collect();
        let mut wider = untried.iter().map(|old| job_of(old, desk));
        let again = inside(job, &untried, desk) && wider.all(|old| inside(&old, &branch, desk));
        return if again { vec![] } else { keys(named) };
    }

    // 写明了是别的单的。答未决项的，管得到它说的那一处就行；补缺口的，不能管到那张单外面去。
    // 哪一种都只能用一次：接过它的停滞了，再接它就是接着那一张，上面已经认出来了。
    let here = desk.reach(job.target, job.spans).unwrap_or_default();
    let new_question = |one: &Ref| {
        let Ref::Question(number) = one else {
            return false;
        };
        let at = desk.question(*number).map_or(&[][..], |one| &one.at);
        let near = at.is_empty() || here.is_empty() || desk.layout.overlap(at, &here);
        near && !stuck.iter().any(|old| desk.theirs(one, old))
    };
    if job.refs.iter().any(new_question) || inside(job, &calm, desk) {
        return vec![];
    }

    let unfinished = |old: &&Existing| {
        let left = desk.left(old);
        // 全核过了还在打转的，说不出差在哪里，都算碰得到。
        let reached = left.is_empty() || desk.layout.overlap(&here, &left);
        reached && desk.branch(old).any(|one| alike(job, one, desk))
    };
    let from = stuck.iter().copied().filter(unfinished).collect();
    keys(inside_of(job, from, desk))
}

/// 照着哪几张没有停滞过的单排的：写明了补它的缺口；没有写的，看是不是照原来就排着的再排，
/// 或者同一条要求、同一种活，这次刚停放的。
pub(super) fn calm<'a>(job: &Job<'_>, desk: &Desk<'a>) -> Vec<&'a Existing> {
    let calm = desk.orders.iter().filter(|old| !desk.stuck(old));
    let mine = calm.filter(|old| {
        let gap = |one: &Ref| matches!(one, Ref::Gap(_)) && desk.theirs(one, old);
        // 停放了、已经重排过一次的，不写明就不算。
        let just_parked = old.parked() && !desk.basis.stopped.contains(&old.order.key);
        touch(job, &job_of(old, desk), desk)
            && (job.refs.iter().any(gap)
                || untried(job, old, desk)
                || (just_parked && alike(job, old, desk)))
    });
    mine.collect()
}

/// 原来就排着、还没有开始的同样的活。照它再排，换个名字、合成一张、分成几张，都还是它。
fn untried(job: &Job<'_>, old: &Existing, desk: &Desk<'_>) -> bool {
    old.unbegun() && same_job(job, &job_of(old, desk), desk)
}

/// 接的有同一条编辑的要求，又是同一种活。
fn alike(job: &Job<'_>, old: &Existing, desk: &Desk<'_>) -> bool {
    let refs = desk.basis.refs.get(&old.order.key);
    let asked = |one| refs.is_some_and(|refs| refs.contains(&Ref::Request(one)));
    requests(job.refs).any(asked) && same_kind(job, &job_of(old, desk))
}

fn keys(orders: Vec<&Existing>) -> Vec<OrderKey> {
    let keys = orders.into_iter().map(|old| old.order.key.clone());
    keys.collect()
}

/// 管的地方全在哪几支里。哪一支都装不下、几支合起来才装得下的，是把几支合成了一张。
fn inside_of<'a>(job: &Job<'_>, olds: Vec<&'a Existing>, desk: &Desk<'_>) -> Vec<&'a Existing> {
    let mut olds = olds;
    olds.retain(|old| touch(job, &job_of(old, desk), desk));
    let branch = |old: &Existing| desk.branch(old).collect::<Vec<_>>();
    let mut each = olds.clone();
    each.retain(|old| inside(job, &branch(old), desk));
    let all: Vec<_> = olds.iter().flat_map(|old| branch(old)).collect();
    if each.is_empty() && !job.spans.is_empty() && inside(job, &all, desk) {
        return olds;
    }
    each
}

/// 同一种活：都是读正文；不读的，写的是同一种文档，或者同一类活。
///
/// 细查换成通读、换成专项，还是在读那几段。跨章核对、写报告接不了没读完的那几段，是另一件事。
fn same_kind(one: &Job<'_>, other: &Job<'_>) -> bool {
    match (one.spans.is_empty(), other.spans.is_empty()) {
        (false, false) => true,
        (true, true) => {
            one.document == other.document && (one.document.is_some() || one.work == other.work)
        }
        _ => false,
    }
}
