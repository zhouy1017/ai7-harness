//! 读章时容易记错、漏掉的几条。

#[test]
fn distinguish_status_presence_and_corrections() {
    let cast = include_str!("../../../assets/skills/reading.cast.md");
    let plot = include_str!("../../../assets/skills/reading.plot.md");
    for rule in [
        "传闻",
        "原来没死",
        "范围",
        "主体是对方",
        "师徒",
        "结拜",
        "葬在",
        "想去",
        "籍贯",
        "职务",
        "更正前文",
        "序号",
        "通行称谓",
    ] {
        assert!(cast.contains(rule), "{rule}");
    }
    for rule in [
        "当时在场",
        "被说起",
        "想念",
        "办后事",
        "死者",
        "丢东西",
        "事实",
        "更正",
    ] {
        assert!(plot.contains(rule), "{rule}");
    }
}

#[test]
fn both_reading_skills_keep_their_mount_and_respect_editor_corrections() {
    assert!(ai7_tests::task_id().is_some());
    for (id, text) in [
        (
            "reading.cast",
            include_str!("../../../assets/skills/reading.cast.md"),
        ),
        (
            "reading.plot",
            include_str!("../../../assets/skills/reading.plot.md"),
        ),
    ] {
        assert!(text.lines().any(|line| line == format!("id: {id}")));
        assert!(text.lines().any(|line| line == "mount: M2"));
        assert!(text.contains("以编辑更正为准"));
    }
}
