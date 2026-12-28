//! 规则建议、学到的习惯。本书的建议在这本书自己的库里，别的在本社库里。

use ai7_protocol::{
    error::ServiceError,
    ops::learning::{
        ChangeHabit, DecideSuggestion, Habit, LearnedFrom, LearningNow, ReadHabits, ReadInfluences,
        ReadLearnedFrom, ReadSuggestions, Suggestion, SwitchLearning,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, InBook, Reading};

pub(crate) fn state(_: &Reading, (): &()) -> Found<LearningNow> {
    stub()
}

pub(crate) fn suggestions(_: &Reading, _: &ReadSuggestions) -> Found<Page<Suggestion>> {
    stub()
}

pub(crate) fn suggestions_in_book(_: &InBook, _: &ReadSuggestions) -> Found<Page<Suggestion>> {
    stub()
}

pub(crate) fn evidence(_: &Reading, _: &ReadLearnedFrom) -> Found<Page<LearnedFrom>> {
    stub()
}

pub(crate) fn evidence_in_book(_: &InBook, _: &ReadLearnedFrom) -> Found<Page<LearnedFrom>> {
    stub()
}

pub(crate) fn habits(_: &Reading, _: &ReadHabits) -> Found<Page<Habit>> {
    stub()
}

pub(crate) fn influences(_: &InBook, _: &ReadInfluences) -> Found<Vec<Habit>> {
    stub()
}

pub(crate) fn decide(_: &mut Write<'_>, _: &DecideSuggestion) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn change_habit(_: &mut Write<'_>, _: &ChangeHabit) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn switch(_: &mut Write<'_>, _: &SwitchLearning) -> Result<(), ServiceError> {
    stub()
}
