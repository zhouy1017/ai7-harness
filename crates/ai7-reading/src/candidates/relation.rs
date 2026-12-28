//! 每一种亲属：高几辈、是男是女、是长是幼，对方是男是女，反过来对方可以是哪几种；哪两种放在一起说得通。

use ai7_protocol::work::norm::Kin::{self, *};

/// 哪一种关系。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Group {
    /// 生身父母。没写明是继父、养父的也在这里。
    Parent,
    /// 继父母、养父母。
    RaisedBy,
    Child,
    Raised,
    Sibling,
    Cousin,
    Spouse,
    FormerSpouse,
    FathersParent,
    MothersParent,
    SonsChild,
    DaughtersChild,
    GreatGrandParent,
    GreatGrandChild,
    /// 伯、叔、姑和他们的配偶。
    FathersSide,
    /// 舅、姨和他们的配偶。
    MothersSide,
    BrothersChild,
    SistersChild,
    /// 岳父母、公婆。
    SpousesParent,
    /// 女婿、儿媳。
    ChildsSpouse,
    /// 嫂子、弟媳、姐夫、妹夫。
    SiblingsSpouse,
    /// 大伯子、小姨子这些。
    SpousesSibling,
    /// 妯娌、连襟。
    SideBySide,
    /// 只分得出辈分的。
    Other,
}

/// 甲是乙的这一种。
#[derive(Clone, Copy)]
pub(super) struct Traits {
    pub group: Group,
    /// 甲比乙高几辈。
    pub up: i64,
    pub male: Option<bool>,
    /// 同辈里甲排在前面，还是后面。
    pub elder: Option<bool>,
    /// 听得出乙是男是女的。
    pub other_male: Option<bool>,
    /// 乙可以是甲的哪几种。
    pub back: &'static [Kin],
}

const M: Option<bool> = Some(true);
const F: Option<bool> = Some(false);
const OLD: Option<bool> = Some(true);
const YOUNG: Option<bool> = Some(false);

const CHILDREN: &[Kin] = &[Son, Daughter];
const RAISED: &[Kin] = &[StepSon, StepDaughter, FosterSon, FosterDaughter];
const PARENTS: &[Kin] = &[Father, Mother];
const RAISED_BY: &[Kin] = &[StepFather, StepMother, FosterFather, FosterMother];
const YOUNGER: &[Kin] = &[YoungerBrother, YoungerSister];
const ELDER: &[Kin] = &[ElderBrother, ElderSister];
const YOUNGER_COUSINS: &[Kin] = &[YoungerCousin, YoungerCousinSister];
const ELDER_COUSINS: &[Kin] = &[ElderCousin, ElderCousinSister];
const GRANDCHILDREN: &[Kin] = &[GrandSon, GrandDaughter];
const DAUGHTERS: &[Kin] = &[DaughtersSon, DaughtersDaughter];
const GREAT: &[Kin] = &[GreatGrandSon, GreatGrandDaughter];
const NEPHEWS: &[Kin] = &[Nephew, Niece];
const SISTERS: &[Kin] = &[SistersSon, SistersDaughter];
const FATHERS_SIDE: &[Kin] = &[
    FathersElderBrother,
    FathersYoungerBrother,
    FathersElderBrothersWife,
    FathersYoungerBrothersWife,
    FathersSister,
    FathersSistersHusband,
];
const MOTHERS_SIDE: &[Kin] = &[
    MothersBrother,
    MothersBrothersWife,
    MothersSister,
    MothersSistersHusband,
];
/// 嫂子可以是跟着丈夫、妻子叫的：对方也可以是弟媳、妹夫。姐夫、弟媳、妹夫一样。
const TO_ELDER_BROTHERS_WIFE: &[Kin] = &[
    HusbandsYoungerBrother,
    HusbandsYoungerSister,
    YoungerBrothersWife,
    YoungerSistersHusband,
];
const TO_YOUNGER_BROTHERS_WIFE: &[Kin] = &[
    HusbandsElderBrother,
    HusbandsElderSister,
    ElderBrothersWife,
    ElderSistersHusband,
];
const TO_ELDER_SISTERS_HUSBAND: &[Kin] = &[
    WifesYoungerBrother,
    WifesYoungerSister,
    YoungerSistersHusband,
    YoungerBrothersWife,
];
const TO_YOUNGER_SISTERS_HUSBAND: &[Kin] = &[
    WifesElderBrother,
    WifesElderSister,
    ElderSistersHusband,
    ElderBrothersWife,
];

pub(super) fn traits(kin: Kin) -> Traits {
    use Group::*;
    let (group, up, male, elder, other_male, back): (_, _, _, _, _, &[Kin]) = match kin {
        Father => (Parent, 1, M, None, None, CHILDREN),
        Mother => (Parent, 1, F, None, None, CHILDREN),
        StepFather | FosterFather => (RaisedBy, 1, M, None, None, RAISED),
        StepMother | FosterMother => (RaisedBy, 1, F, None, None, RAISED),
        Son => (Child, -1, M, None, None, PARENTS),
        Daughter => (Child, -1, F, None, None, PARENTS),
        StepSon | FosterSon => (Raised, -1, M, None, None, RAISED_BY),
        StepDaughter | FosterDaughter => (Raised, -1, F, None, None, RAISED_BY),
        ElderBrother => (Sibling, 0, M, OLD, None, YOUNGER),
        ElderSister => (Sibling, 0, F, OLD, None, YOUNGER),
        YoungerBrother => (Sibling, 0, M, YOUNG, None, ELDER),
        YoungerSister => (Sibling, 0, F, YOUNG, None, ELDER),
        Brother => (Sibling, 0, M, None, None, &[Brother, Sister]),
        Sister => (Sibling, 0, F, None, None, &[Brother, Sister]),
        ElderCousin => (Cousin, 0, M, OLD, None, YOUNGER_COUSINS),
        ElderCousinSister => (Cousin, 0, F, OLD, None, YOUNGER_COUSINS),
        YoungerCousin => (Cousin, 0, M, YOUNG, None, ELDER_COUSINS),
        YoungerCousinSister => (Cousin, 0, F, YOUNG, None, ELDER_COUSINS),
        Husband => (Spouse, 0, M, None, F, &[Wife]),
        Wife => (Spouse, 0, F, None, M, &[Husband]),
        FormerHusband => (FormerSpouse, 0, M, None, F, &[FormerWife]),
        FormerWife => (FormerSpouse, 0, F, None, M, &[FormerHusband]),
        GrandFather => (FathersParent, 2, M, None, None, GRANDCHILDREN),
        GrandMother => (FathersParent, 2, F, None, None, GRANDCHILDREN),
        MothersFather => (Group::MothersParent, 2, M, None, None, DAUGHTERS),
        MothersMother => (Group::MothersParent, 2, F, None, None, DAUGHTERS),
        GrandSon => (SonsChild, -2, M, None, None, &[GrandFather, GrandMother]),
        GrandDaughter => (SonsChild, -2, F, None, None, &[GrandFather, GrandMother]),
        DaughtersSon => (
            DaughtersChild,
            -2,
            M,
            None,
            None,
            &[MothersFather, MothersMother],
        ),
        DaughtersDaughter => (
            DaughtersChild,
            -2,
            F,
            None,
            None,
            &[MothersFather, MothersMother],
        ),
        GreatGrandFather => (GreatGrandParent, 3, M, None, None, GREAT),
        GreatGrandMother => (GreatGrandParent, 3, F, None, None, GREAT),
        GreatGrandSon => (
            GreatGrandChild,
            -3,
            M,
            None,
            None,
            &[GreatGrandFather, GreatGrandMother],
        ),
        GreatGrandDaughter => (
            GreatGrandChild,
            -3,
            F,
            None,
            None,
            &[GreatGrandFather, GreatGrandMother],
        ),
        FathersElderBrother | FathersYoungerBrother | FathersSistersHusband => {
            (FathersSide, 1, M, None, None, NEPHEWS)
        }
        FathersElderBrothersWife | FathersYoungerBrothersWife | FathersSister => {
            (FathersSide, 1, F, None, None, NEPHEWS)
        }
        MothersBrother | MothersSistersHusband => (MothersSide, 1, M, None, None, SISTERS),
        MothersBrothersWife | MothersSister => (MothersSide, 1, F, None, None, SISTERS),
        Nephew => (BrothersChild, -1, M, None, None, FATHERS_SIDE),
        Niece => (BrothersChild, -1, F, None, None, FATHERS_SIDE),
        SistersSon => (SistersChild, -1, M, None, None, MOTHERS_SIDE),
        SistersDaughter => (SistersChild, -1, F, None, None, MOTHERS_SIDE),
        WifesFather => (SpousesParent, 1, M, None, M, &[SonInLaw]),
        WifesMother => (SpousesParent, 1, F, None, M, &[SonInLaw]),
        HusbandsFather => (SpousesParent, 1, M, None, F, &[DaughterInLaw]),
        HusbandsMother => (SpousesParent, 1, F, None, F, &[DaughterInLaw]),
        SonInLaw => (ChildsSpouse, -1, M, None, None, &[WifesFather, WifesMother]),
        DaughterInLaw => (
            ChildsSpouse,
            -1,
            F,
            None,
            None,
            &[HusbandsFather, HusbandsMother],
        ),
        ElderBrothersWife => (SiblingsSpouse, 0, F, OLD, None, TO_ELDER_BROTHERS_WIFE),
        YoungerBrothersWife => (SiblingsSpouse, 0, F, YOUNG, None, TO_YOUNGER_BROTHERS_WIFE),
        ElderSistersHusband => (SiblingsSpouse, 0, M, OLD, None, TO_ELDER_SISTERS_HUSBAND),
        YoungerSistersHusband => (
            SiblingsSpouse,
            0,
            M,
            YOUNG,
            None,
            TO_YOUNGER_SISTERS_HUSBAND,
        ),
        HusbandsElderBrother => (SpousesSibling, 0, M, OLD, F, &[YoungerBrothersWife]),
        HusbandsElderSister => (SpousesSibling, 0, F, OLD, F, &[YoungerBrothersWife]),
        HusbandsYoungerBrother => (SpousesSibling, 0, M, YOUNG, F, &[ElderBrothersWife]),
        HusbandsYoungerSister => (SpousesSibling, 0, F, YOUNG, F, &[ElderBrothersWife]),
        WifesElderBrother => (SpousesSibling, 0, M, OLD, M, &[YoungerSistersHusband]),
        WifesElderSister => (SpousesSibling, 0, F, OLD, M, &[YoungerSistersHusband]),
        WifesYoungerBrother => (SpousesSibling, 0, M, YOUNG, M, &[ElderSistersHusband]),
        WifesYoungerSister => (SpousesSibling, 0, F, YOUNG, M, &[ElderSistersHusband]),
        BrothersWives => (SideBySide, 0, F, None, F, &[BrothersWives]),
        SistersHusbands => (SideBySide, 0, M, None, M, &[SistersHusbands]),
        OtherElder => (Other, 1, None, None, None, &[OtherYounger]),
        OtherPeer => (Other, 0, None, None, None, &[OtherPeer]),
        OtherYounger => (Other, -1, None, None, None, &[OtherElder]),
    };
    Traits {
        group,
        up,
        male,
        elder,
        other_male,
        back,
    }
}

/// 同两个人的两种说法。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Fit {
    Clash,
    /// 不是一种，也可能是跟着别人叫的、换了个叫法。照出，写明。
    Loose,
    Same,
}

/// 两样可以都对：继父也叫父亲，表亲可以成亲，舅舅可以是岳父，伯父可以是养父，妯娌里大的那个是嫂子。
const BOTH: &[(Group, Group)] = &[
    (Group::Parent, Group::RaisedBy),
    (Group::RaisedBy, Group::RaisedBy),
    (Group::Child, Group::Raised),
    (Group::Raised, Group::Raised),
    (Group::Sibling, Group::Sibling),
    (Group::Spouse, Group::FormerSpouse),
    (Group::Cousin, Group::Spouse),
    (Group::Cousin, Group::FormerSpouse),
    (Group::Cousin, Group::SiblingsSpouse),
    (Group::Cousin, Group::SpousesSibling),
    (Group::Cousin, Group::SideBySide),
    (Group::SiblingsSpouse, Group::SideBySide),
    (Group::FathersSide, Group::SpousesParent),
    (Group::MothersSide, Group::SpousesParent),
    (Group::BrothersChild, Group::ChildsSpouse),
    (Group::SistersChild, Group::ChildsSpouse),
    (Group::RaisedBy, Group::FathersSide),
    (Group::RaisedBy, Group::MothersSide),
    (Group::Raised, Group::BrothersChild),
    (Group::Raised, Group::SistersChild),
    (Group::RaisedBy, Group::SpousesParent),
    (Group::Raised, Group::ChildsSpouse),
];
/// 跟着丈夫、妻子叫，把堂表亲叫成亲的，或者两家结了两门亲。
const LOOSE: &[(Group, Group)] = &[
    (Group::Sibling, Group::Cousin),
    (Group::Sibling, Group::SiblingsSpouse),
    (Group::Sibling, Group::SpousesSibling),
    (Group::Sibling, Group::SideBySide),
    (Group::SiblingsSpouse, Group::SpousesSibling),
    (Group::Parent, Group::SpousesParent),
    (Group::Child, Group::ChildsSpouse),
];

/// 甲是乙的 `one`，甲又是乙的 `other`。
pub(super) fn fit(one: Kin, other: Kin) -> Fit {
    if one == other {
        return Fit::Same;
    }
    let (one, other) = (traits(one), traits(other));
    let differ =
        |one: Option<bool>, other: Option<bool>| one.is_some() && other == one.map(|is| !is);
    if differ(one.male, other.male)
        || differ(one.elder, other.elder)
        || differ(one.other_male, other.other_male)
    {
        return Fit::Clash;
    }
    let pair = (one.group.min(other.group), one.group.max(other.group));
    let vague = pair.1 == Group::Other && one.up.signum() == other.up.signum();
    if BOTH.contains(&pair) {
        Fit::Same
    } else if LOOSE.contains(&pair) || vague {
        Fit::Loose
    } else {
        Fit::Clash
    }
}

/// 甲是乙的 `one`，乙是甲的 `other`。
pub(super) fn answers(one: Kin, other: Kin) -> Fit {
    // 反查要两头都许可。例如“公公”限定了对方是女性，单从“儿子”一头看不出来。
    let reverse = |a, b| {
        traits(a)
            .back
            .iter()
            .map(|&back| fit(back, b))
            .max()
            .unwrap_or(Fit::Clash)
    };
    reverse(one, other).min(reverse(other, one))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 两头各说一种，从哪一头看都一样；反过来那几种，辈分、长幼正好倒过来，男女说得到一起。
    #[test]
    fn both_ends_agree() {
        for &one in Kin::ALL {
            let own = traits(one);
            assert!(!own.back.is_empty());
            for &back in own.back {
                let other = traits(back);
                assert_eq!(own.up, -other.up, "{one:?} {back:?}");
                assert_eq!(answers(one, back), Fit::Same, "{one:?} {back:?}");
                assert_eq!(answers(back, one), Fit::Same, "{back:?} {one:?}");
                assert!(own.elder.is_none() || own.elder != other.elder);
                assert!(own.other_male.is_none() || own.other_male == other.male);
            }
            for &other in Kin::ALL {
                assert_eq!(fit(one, other), fit(other, one), "{one:?} {other:?}");
                assert_eq!(
                    answers(one, other),
                    answers(other, one),
                    "{one:?} {other:?}"
                );
            }
        }
        // 组对写的先后就是比的先后，写反了就查不到。
        assert!(BOTH.iter().chain(LOOSE).all(|pair| pair.0 <= pair.1));
    }

    #[test]
    fn who_can_be_two_things_at_once() {
        for (one, other, expected) in [
            (Father, StepFather, Fit::Same),
            (Father, Mother, Fit::Clash),
            (ElderBrother, Brother, Fit::Same),
            (ElderBrother, YoungerBrother, Fit::Clash),
            (ElderCousin, Husband, Fit::Same),
            (ElderCousin, ElderSistersHusband, Fit::Same),
            (MothersBrother, WifesFather, Fit::Same),
            (ElderBrothersWife, BrothersWives, Fit::Same),
            (FathersElderBrother, FathersYoungerBrother, Fit::Clash),
            (FathersYoungerBrother, MothersBrother, Fit::Clash),
            (GrandFather, MothersFather, Fit::Clash),
            (ElderBrother, ElderCousin, Fit::Loose),
            (Father, HusbandsFather, Fit::Loose),
            (WifesFather, HusbandsFather, Fit::Clash),
            (OtherElder, FathersYoungerBrother, Fit::Loose),
            (OtherElder, YoungerBrother, Fit::Clash),
        ] {
            assert_eq!(fit(one, other), expected, "{one:?} {other:?}");
        }
        for (one, other, expected) in [
            (Husband, Wife, Fit::Same),
            (Husband, FormerWife, Fit::Same),
            (Husband, Husband, Fit::Clash),
            (ElderBrother, YoungerSister, Fit::Same),
            (ElderBrother, ElderSister, Fit::Clash),
            (ElderCousin, Wife, Fit::Same),
            (FosterFather, Nephew, Fit::Same),
            (Father, Nephew, Fit::Clash),
            (ElderBrothersWife, YoungerSister, Fit::Loose),
            (ElderBrothersWife, BrothersWives, Fit::Same),
            (FathersYoungerBrother, SistersSon, Fit::Clash),
        ] {
            assert_eq!(answers(one, other), expected, "{one:?} {other:?}");
        }
    }
}
