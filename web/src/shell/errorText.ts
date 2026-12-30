import type { ServiceError } from "../generated/ServiceError";

/** 一条文案写三件事：发生了什么，对编辑的工作有什么影响，现在可以做什么。 */
export type ErrorText = { what: string; impact: string; action: string };

type Reason<Code extends ServiceError["code"]> = Extract<
  ServiceError,
  { code: Code }
>["reason"];

/** 按“错误码加原因”查。协议里加了原因而这里没有文案，就编译不过。 */
const ERROR_TEXTS: {
  [Code in ServiceError["code"]]: Record<Reason<Code>["kind"], ErrorText>;
} = {
  FRAME_TRUNCATED: {
    connection_closed: {
      what: "和后台服务的连接中途断了。",
      impact: "刚才的内容没有收完整。",
      action: "重新连接后再试一次。",
    },
  },
  FRAME_TOO_LONG: {
    over_limit: {
      what: "这次要处理的内容太多。",
      impact: "这一步没有做，已保存的内容不受影响。",
      action: "分成几次来做。",
    },
  },
  FRAME_MALFORMED: {
    not_utf8: {
      what: "收到的内容里有读不出来的文字。",
      impact: "软件暂时不能继续和后台服务配合。",
      action: "重新打开软件。",
    },
    unknown_message: {
      what: "收到了认不出来的内容。",
      impact: "软件暂时不能继续和后台服务配合。",
      action: "重新打开软件。",
    },
  },
  PROTOCOL_MISMATCH: {
    client_older: {
      what: "正在用的窗口比后台服务旧。",
      impact: "两边对不上，暂时不能使用。",
      action: "关掉软件，重新打开。",
    },
    client_newer: {
      what: "后台服务还是旧的。",
      impact: "两边对不上，暂时不能使用。",
      action: "关掉软件，重新打开。",
    },
  },
  EDIT_STALE: {
    text_changed: {
      what: "这段文字在别处已经改过了。",
      impact: "刚才的修改还没有存进去，草稿还在。",
      action: "看看两边的不同，再决定怎么改。",
    },
    marks_changed: {
      what: "这里的批注刚刚变过。",
      impact: "刚才的处理没有做，批注和稿件都没有变。",
      action: "看看现在的批注，再处理一次。",
    },
    versions_changed: {
      what: "这部稿件刚刚多了或者少了一版。",
      impact: "刚才这一步没有做，稿件没有变。",
      action: "看看现在有哪些版本，再做一次。",
    },
    rules_changed: {
      what: "规则刚刚在别处改过。",
      impact: "刚才的修改没有存进去。",
      action: "看看现在的规则，再改一次。",
    },
    catalog_changed: {
      what: "书目刚刚在别处改过。",
      impact: "刚才的修改没有存进去。",
      action: "看看现在的书目，再改一次。",
    },
    tasks_changed: {
      what: "任务刚刚有了变化。",
      impact: "刚才这一步没有做，已经交出来的都在。",
      action: "看看任务现在怎么样，再决定。",
    },
    findings_changed: {
      what: "找到的问题刚刚有了变化。",
      impact: "刚才的处理没有做，稿件没有变。",
      action: "看看现在的清单，再处理一次。",
    },
    documents_changed: {
      what: "这部稿件的文档刚刚有了变化。",
      impact: "刚才的修改没有存进去，文字还在窗口里。",
      action: "看看现在的样子，再决定怎么改。",
    },
    settings_changed: {
      what: "设置刚刚在别处改过。",
      impact: "刚才的修改没有存进去。",
      action: "看看现在的设置，再改一次。",
    },
    history_changed: {
      what: "稿件刚刚又有了新的改动。",
      impact: "没有撤销，稿件没有变。",
      action: "看看最后改了什么，再撤销一次。",
    },
    materials_changed: {
      what: "资料刚刚在别处改过。",
      impact: "刚才的修改没有存进去。",
      action: "看看现在的资料，再改一次。",
    },
    skills_changed: {
      what: "技能刚刚在别处改过。",
      impact: "刚才的修改没有存进去。",
      action: "看看现在的技能，再改一次。",
    },
    learning_changed: {
      what: "规则建议或者习惯刚刚有了变化。",
      impact: "刚才这一步没有做。",
      action: "看看现在的样子，再决定。",
    },
    talks_changed: {
      what: "工作区刚刚有了变化。",
      impact: "刚才这一步没有做，对话都在。",
      action: "看看现在的对话，再做一次。",
    },
  },
  EDIT_INVALID: {
    bad_position: {
      what: "刚才的修改和保存的文字对不上。",
      impact: "这处修改没有存进去，草稿还在。",
      action: "看看两边的不同，再决定怎么改。",
    },
    no_such_paragraph: {
      what: "正在改的这一段已经不在稿件里了。",
      impact: "这处修改没有存进去，草稿还在。",
      action: "看看两边的不同，再决定怎么改。",
    },
    no_changes: {
      what: "没有要保存的修改。",
      impact: "稿件没有变。",
      action: "看看改动还在不在，缺的再改一次。",
    },
    read_only: {
      what: "这处文字在表格里，现在只能看，不能改。",
      impact: "这处修改没有存进去，表格没有变。",
      action: "导出以后，在文字处理软件里改。",
    },
  },
  POSITION_INVALID: {
    bad_range: {
      what: "要找的这处文字和稿件对不上。",
      impact: "这一步没有做，稿件没有变。",
      action: "刷新稿件，重新选一次。",
    },
    no_such_paragraph: {
      what: "要找的这一段已经不在稿件里了。",
      impact: "这一步没有做，稿件没有变。",
      action: "刷新稿件，重新选一次。",
    },
  },
  NOT_FOUND: {
    manuscript: {
      what: "这部稿件找不到了。",
      impact: "没有打开，也没有改动别的内容。",
      action: "回到书目，看看它还在不在。",
    },
    book: {
      what: "这本书找不到了。",
      impact: "什么都没有改动。",
      action: "回到书目，看看它是不是已经删掉。",
    },
    person: {
      what: "这个人已经不在名单里了。",
      impact: "什么都没有改动。",
      action: "看看现在的名单，再选一次。",
    },
    mark: {
      what: "这条批注已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在的批注，再处理一次。",
    },
    rule: {
      what: "这条规则已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在的规则，再选一次。",
    },
    version: {
      what: "这一版已经不在了。",
      impact: "稿件没有变。",
      action: "看看现在有哪些版本，再选一次。",
    },
    round: {
      what: "这一稿已经不在了。",
      impact: "稿件没有变。",
      action: "看看现在有哪几稿，再选一次。",
    },
    restore: {
      what: "那一次恢复已经找不到了。",
      impact: "稿件没有变。",
      action: "看看现在有哪些版本，再决定怎么做。",
    },
    file: {
      what: "刚才选的文件用不了了。",
      impact: "什么都没有改动。",
      action: "重新选一次文件。",
    },
    import: {
      what: "这次导入的预览已经关掉了。",
      impact: "什么都没有导进来。",
      action: "重新选一次文件。",
    },
    package: {
      what: "这份备份包已经关掉了。",
      impact: "现在的书稿不受影响。",
      action: "重新选一次备份包。",
    },
    task: {
      what: "这个任务已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在的任务，再选一次。",
    },
    document: {
      what: "这一篇文档已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些文档，再选一次。",
    },
    aside: {
      what: "这份改稿或者回答已经丢弃了。",
      impact: "稿件没有变。",
      action: "需要的话，重新改一次或者再问一次。",
    },
    scheme: {
      what: "这个审阅方案已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些方案，再选一次。",
    },
    account: {
      what: "这个账号已经移除了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些账号，再选一次。",
    },
    evaluation: {
      what: "这套评估方案已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些方案，再选一次。",
    },
    final_version: {
      what: "这一次发稿的记录找不到了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪几次发稿，再选一次。",
    },
    delivery: {
      what: "这一版交付包已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪几版，再选一次。",
    },
    maintenance: {
      what: "这条维护记录已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在的记录，再选一次。",
    },
    norm: {
      what: "这份规范文件已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些规范文件，再选一次。",
    },
    clause: {
      what: "这一条在规范文件里找不到了。",
      impact: "什么都没有改动。",
      action: "重新打开这份规范文件，再选一次。",
    },
    word_list: {
      what: "这张字表已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些字表，再选一次。",
    },
    material: {
      what: "这份资料已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些资料，再选一次。",
    },
    example: {
      what: "这篇范例已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些范例，再选一次。",
    },
    skill: {
      what: "这项技能已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些技能，再选一次。",
    },
    skill_draft: {
      what: "这份技能草稿已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些草稿，再选一次。",
    },
    suggestion: {
      what: "这条规则建议已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在的建议，再处理一次。",
    },
    habit: {
      what: "这条习惯已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在的习惯，再选一次。",
    },
    comparison: {
      what: "这次对照的结果找不到了。",
      impact: "什么都没有改动。",
      action: "重新对照一次。",
    },
    card: {
      what: "这张升级卡已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪几张，再选一次。",
    },
    series: {
      what: "这个书系已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些书系，再选一次。",
    },
    conflict: {
      what: "两卷对不上的这一处已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在的清单，再处理一次。",
    },
    note: {
      what: "返稿里的这一条已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在的清单，再处理一次。",
    },
    agreement: {
      what: "和作者说好的这件事已经不在记录里了。",
      impact: "什么都没有改动。",
      action: "看看现在的记录，再选一次。",
    },
    claim: {
      what: "这一条说法已经不在稿件里，或者重新抽取过。",
      impact: "什么都没有改动。",
      action: "看看现在的核查清单，再选一次。",
    },
    conversation: {
      what: "这段对话已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些对话，再选一次。",
    },
    proposal: {
      what: "这条修改建议已经不在了。",
      impact: "稿件没有变。",
      action: "看看现在的建议，再处理一次。",
    },
    work_file: {
      what: "这份工作文件已经不在了。",
      impact: "什么都没有改动。",
      action: "看看现在有哪些文件，再选一次。",
    },
  },
  MARK_REFUSED: {
    unplaced: {
      what: "这条批注现在指不准是哪一处文字。",
      impact: "没有处理，稿件没有变。",
      action: "先在稿件里重新指明是哪一处，再处理。",
    },
    not_a_suggestion: {
      what: "这一条不是修改建议。",
      impact: "没有处理，稿件没有变。",
      action: "看看现在的批注，再处理一次。",
    },
    hidden_text: {
      what: "这一条原来要换上去的字里，有几个在原件里看不见。",
      impact:
        "照它改，或者换成别的字，它们都可能露出来，所以没有做，稿件没有变。",
      action:
        "想改就直接在稿件里改，改好了再处理这一条：建议点“拒绝”，批注点“已处理”。",
    },
  },
  RULE_INVALID: {
    wrong_store: {
      what: "这条规则放错了地方。",
      impact: "没有存进去，别的规则不受影响。",
      action: "分清是全社都用，还是只给这本书用，再存一次。",
    },
  },
  UNDO_REFUSED: {
    changed_since: {
      what: "这一步后面又改过同一处文字。",
      impact: "没有撤销，稿件没有变。",
      action: "先撤销后面的，或者直接改这一处。",
    },
    no_such_step: {
      what: "没有可以撤销的了。",
      impact: "稿件没有变。",
      action: "直接改稿件就可以。",
    },
    place_unknown: {
      what: "当时改的是哪一处，现在说不准。",
      impact: "没有撤销，稿件没有变。",
      action: "直接改稿件就可以。",
    },
  },
  VERSION_REFUSED: {
    only_round: {
      what: "这部稿件只有这一稿。",
      impact: "没有删除，稿件没有变。",
      action: "不要这本书的话，到书库里删掉整本。",
    },
    round_in_use: {
      what: "这一稿还有别的内容要用到。",
      impact: "没有删除，稿件没有变。",
      action: "先看看是哪里在用。",
    },
  },
  IMPORT_REFUSED: {
    not_word: {
      what: "这不是能读的稿件文件。",
      impact: "没有导进来，原来的文件没有动。",
      action: "换一个文件。",
    },
    encrypted: {
      what: "这个文件设了密码。",
      impact: "没有导进来，原来的文件没有动。",
      action: "先去掉密码另存一份，再导入那一份。",
    },
    damaged: {
      what: "这个文件不完整，或者已经损坏。",
      impact: "没有导进来，原来的文件没有动。",
      action: "向作者再要一份，或者换一个文件。",
    },
    too_large: {
      what: "这个文件太大。",
      impact: "没有导进来，原来的文件没有动。",
      action: "把里面的图片压小，或者分成几个文件，再导入。",
    },
    too_much: {
      what: "这个文件里的编号、批注或者修改记录多得不正常，铺开来太大。",
      impact: "没有导进来，原来的文件没有动。",
      action: "分成几个文件，或者清掉多余的批注和修改记录另存一份，再导入。",
    },
    has_macros: {
      what: "这个文件里带着会自己运行的程序。",
      impact: "为了安全没有导进来，也没有运行它。",
      action: "另存成普通的文档，再导入那一份。",
    },
    outside_content: {
      what: "这个文件要去别处取内容。",
      impact: "为了安全没有导进来，也没有去取。",
      action: "把用到的内容放进文件里另存一份，再导入。",
    },
    old_format: {
      what: "这份旧格式的文件转换不了。",
      impact: "没有导进来，原来的文件没有动。",
      action: "用原来的软件另存成新格式，再导入那一份。",
    },
    book_not_empty: {
      what: "选的这本书里已经有稿件了，不是空的。",
      impact: "没有导进来，那本书和原来的文件都没有动。",
      action: "重新选一本空的书，或者导成一本新书。",
    },
    review_running: {
      what: "这本书正在审。",
      impact: "没有导进来，那本书和原来的文件都没有动。",
      action: "等它审完，或者先取消审阅，再导入新的一稿。",
    },
  },
  EXPORT_FAILED: {
    cannot_write: {
      what: "这个地方存不了文件。",
      impact: "没有导出，稿件没有变。",
      action: "换个地方存。",
    },
    file_in_use: {
      what: "那个文件正开着，换不掉。",
      impact: "没有导出，原来的文件没有动。",
      action: "先关掉那个文件，再试一次。",
    },
    path_too_long: {
      what: "文件名连同所在的文件夹太长。",
      impact: "没有导出，稿件没有变。",
      action: "换个文件夹层数少、名字短的地方，或者把文件名起短一些。",
    },
    disk_full: {
      what: "磁盘空间不够。",
      impact: "没有导出，也没有留下半个文件。",
      action: "清理一下磁盘，或者换个地方存。",
    },
    check_failed: {
      what: "导出的文件和稿件核对不上。",
      impact: "为了不交出有错的文件，这次没有导出，稿件没有变。",
      action: "再导一次；还是这样就先用备份保住稿件。",
    },
    original_missing: {
      what: "作者交来的原文件找不到了。",
      impact: "没法照原来的样子导出，稿件没有变。",
      action: "从备份里恢复这本书，再导出。",
    },
    no_original: {
      what: "这本书不是从稿件文件导进来的，没有作者交来的原文件。",
      impact: "没有原文件可以照着写，所以没有导出，稿件没有变。",
      action:
        "拿到作者的稿件文件以后，先把它导进来，再导出。现在这本里改过的字不会跟着过去。",
    },
    old_reading: {
      what: "这一稿是从旧版带过来的，或者是用以前的版本导进来的，现在没法照作者的原文件改出一份。",
      impact: "没有导出，稿件没有变。",
      action:
        "有两个办法。一个是把作者的原文件重新导进来，再导出；这本里改过的字和批注不会跟着过去。另一个是打开稿件，全部选中、复制，贴到文字处理软件里；只有字能过去，批注和排版过不去。",
    },
    changed: {
      what: "看过以后，稿件或者批注又变了。",
      impact: "没有导出，原来的文件没有动。",
      action: "把要带出去的重新看一遍，再导出。",
    },
    table: {
      what: "有一处改动在表格里，现在写不回稿件文件。",
      impact: "没有导出，稿件没有变。",
      action: "把这张表恢复成原来的样子，想改的地方写成建议或者批注，再导出。",
    },
    character: {
      what: "有一段里夹着一个看不见的特殊字符，稿件文件存不下它。",
      impact: "没有导出，稿件没有变。",
      action:
        "把这一段重新打一遍，删掉原来那一段，再导出。不要复制，复制会把它一起带过去。",
    },
    mark_character: {
      what: "有一段上的建议、批注、回复或者署名里，夹着一个看不见的特殊字符，稿件文件存不下它。",
      impact: "没有导出，稿件没有变。",
      action: "把那一条删掉重写，再导出。",
    },
    stranger: {
      what: "有一段里的注号、图片或者公式，在作者交来的原文件里找不到。",
      impact: "没有导出，稿件没有变。",
      action: "把这一段的字另打成一段，删掉原来这一段，再导出。",
    },
    mixed: {
      what: "有一处字和图或者注号排在一起，是特殊的排版，改了写不回去。",
      impact: "没有导出，稿件没有变。",
      action: "撤销这处改动，想改的地方写成批注，再导出。",
    },
    nowhere: {
      what: "有一段是新加的注文，作者交来的原文件里没有这种注。",
      impact: "没有导出，稿件没有变。",
      action: "删掉这一段，把字写进正文或者批注，再导出。",
    },
    text: {
      what: "有一段写进文件以后，和稿件对不上。",
      impact: "为了不交出有错的文件，没有导出，稿件没有变。",
      action: "把这一段的字另打成一段，删掉原来这一段，再导出。",
    },
    comments: {
      what: "有一段上的批注写进文件以后，位置不对。",
      impact: "为了不交出有错的文件，没有导出，稿件没有变。",
      action: "删掉这一段上的批注，或者导出时不带批注。",
    },
    original: {
      what: "有一段写进文件以后，全部拒绝修订也回不到作者交来的样子。",
      impact: "为了不交出有错的文件，没有导出，稿件没有变。",
      action: "关掉“编辑已改的地方显示为修订”，再导出。",
    },
    imported: {
      what: "有一条作者的批注或者建议，和原文件里的对不上号。",
      impact: "没有导出，稿件没有变。",
      action: "记下它写了什么，把它删掉，自己另写一条，再导出。",
    },
  },
  PACKAGE_REFUSED: {
    one_book_only: {
      what: "这份备份包里只有一本书。",
      impact: "为了不丢掉别的书，没有拿它换掉整个书库。",
      action: "换一份整个书库的备份包，或者只恢复这一本。",
    },
    no_books: {
      what: "这份备份包里没有书。",
      impact: "现在的书稿不受影响。",
      action: "换一份备份包。",
    },
    undecided: {
      what: "还有两边不一样的地方没有选。",
      impact: "还没有合并，现在的书稿没有变。",
      action: "把每一处选好用哪一边，再合并。",
    },
    path_too_long: {
      what: "要存的地方，文件夹层数太多，或者名字太长。",
      impact: "备份没有写出来，现在的书稿不受影响。",
      action: "换个文件夹层数少、名字短的地方存，或者把文件名起短一些。",
    },
    data_folder_too_deep: {
      what: "软件自己放书稿的文件夹，层数太多，或者名字太长。",
      impact: "这一步没有做成，现在的书稿不受影响。",
      action:
        "先关掉软件，把整个软件文件夹挪到层数少、名字短的地方，再打开重做一次。",
    },
  },
  WRITE_ID_REUSED: {
    different_params: {
      what: "同一次修改前后送来了两份不同的内容。",
      impact: "先送到的那份已经保存，后一份没有存。",
      action: "看看已保存的内容，缺的再改一次。",
    },
  },
  CANCELLED: {
    nothing_written: {
      what: "已经取消。",
      impact: "什么都没有改动。",
      action: "需要的话可以重新做。",
    },
  },
  TIMED_OUT: {
    nothing_written: {
      what: "等的时间太长，这一步停下了。",
      impact: "什么都没有改动。",
      action: "再试一次。",
    },
  },
  SERVICE_INTERRUPTED: {
    nothing_written: {
      what: "后台服务断开了。",
      impact: "刚才这一步没有做，什么都没有改动。",
      action: "重新连接后再试一次。",
    },
  },
  SERVICE_STOPPED: {
    cannot_start: {
      what: "后台服务打不开。",
      impact: "暂时不能读稿件，也不能保存。",
      action: "有没保存的文字就先另存，再重新打开软件；还不行就重新安装。",
    },
    keeps_failing: {
      what: "后台服务接连中断，不再自动重新打开。",
      impact: "已保存的内容都在；没保存的文字只在这个窗口里。",
      action: "先把没保存的文字另存，再重新打开软件。",
    },
  },
  STORAGE_FAILED: {
    nothing_written: {
      what: "没有存进去。",
      impact: "已保存的内容没有变，刚才的修改还在窗口里。",
      action: "看看磁盘还有没有空间，再试一次。",
    },
    unreadable: {
      what: "本机保存的内容读不出来。",
      impact: "暂时打不开稿件，软件没有去改动它。",
      action: "重新打开软件；还不行就从备份恢复。",
    },
    unknown_format: {
      what: "认不出这份内容是什么软件存的。",
      impact: "为了不弄坏它，这里没有打开。",
      action: "重新打开软件；还不行就从备份恢复。",
    },
    newer_format: {
      what: "这份内容是更新版本的软件存的。",
      impact: "为了不弄坏它，这里没有打开，内容都还在。",
      action: "把软件更新到最新版，再打开。",
    },
    disk_low: {
      what: "磁盘快满了，新的修改先不存。",
      impact: "已保存的内容没有变，刚才的修改还在窗口里。",
      action: "清理一下磁盘，再试一次。",
    },
    upgrade_needs_space: {
      what: "要先把旧内容换成新格式，磁盘空间不够。",
      impact: "还没有动手，原来的内容都在。",
      action: "清理一下磁盘，再重新打开软件。",
    },
    upgrade_failed: {
      what: "把旧内容换成新格式时没有做成。",
      impact: "原来的内容没有变，暂时打不开。",
      action: "重新打开软件再试；还不行就先用原来的版本。",
    },
    book_missing: {
      what: "这本书的文件找不到了。",
      impact: "这本书打不开，别的书不受影响。",
      action: "从备份里恢复这本书。",
    },
    damaged: {
      what: "保存的内容有损坏。",
      impact: "软件没有去改动它，但是看到的可能不全。",
      action: "先把正在改的文字另存，再从备份恢复。",
    },
    package_damaged: {
      what: "这份备份包打不开，或者已经损坏。",
      impact: "现在的书稿不受影响。",
      action: "换一份备份包。",
    },
    in_use: {
      what: "存书稿的文件正被别的软件占着。",
      impact: "暂时打不开书稿，内容都还在，没有坏。",
      action:
        "多半是同步或者备份的软件，先把它关掉，再重新打开本软件；还不行，就重新开机。",
    },
    read_interrupted: {
      what: "本机保存的内容，这一次没有读出来。",
      impact: "这一步没有做，什么都没有改动。",
      action: "再试一次；还不行，看看存书稿的磁盘接好没有。",
    },
  },
  OUTCOME_UNKNOWN: {
    no_receipt: {
      what: "还不知道刚才的修改存上了没有。",
      impact: "可能已经存上，也可能没有。",
      action: "点“查一下结果”。不会重复保存。",
    },
    unanswered: {
      what: "还不知道刚才那件事办成了没有。",
      impact: "可能已经办了，也可能没有。",
      action: "请先查一下现在的情况，再决定要不要重做。",
    },
    import_unfinished: {
      what: "导入中途停下了，还不知道做到哪里。",
      impact: "已经导进来的都在，旧库没有动过。",
      action: "再开始一次导入，会接着上次做。",
    },
  },
  NOT_IMPLEMENTED: {
    stub: {
      what: "这个功能还没有做好。",
      impact: "什么都没有改动。",
      action: "先用别的功能。",
    },
  },
  CREDENTIAL_FAILED: {
    unavailable: {
      what: "系统保险箱现在用不了。",
      impact: "密钥没有读写成，稿件不受影响。",
      action: "稍后再试一次。",
    },
    denied: {
      what: "系统没有放行读写这把密钥。",
      impact: "密钥没有读写成。",
      action: "先在系统弹出的提示里放行，再试一次。",
    },
    damaged: {
      what: "存着的密钥读不出来。",
      impact: "暂时用不了这个服务。",
      action: "重新填写密钥。",
    },
    missing: {
      what: "这台电脑上没有这把密钥。",
      impact: "暂时用不了这个服务。",
      action: "填写密钥。",
    },
    occupied: {
      what: "这里已经存着另一把密钥。",
      impact: "原来的密钥没有动。",
      action: "要换掉它，请用“替换”。",
    },
    invalid_input: {
      what: "这不像服务给的密钥。",
      impact: "什么都没有保存。",
      action: "重新复制密钥填进来，网页登录信息不能当密钥用。",
    },
    unconfirmed: {
      what: "没等到系统保险箱的结果。",
      impact: "可能已经改了，也可能没有。",
      action: "先查一下密钥的状态，再决定要不要重做。",
    },
  },
  LEGACY_IMPORT: {
    stopped: {
      what: "旧版导入停下了。",
      impact: "旧版的内容没有改动。",
      action: "再导一次。",
    },
  },
  TASK_REFUSED: {
    already_running: {
      what: "已经有一个同样的任务在做。",
      impact: "没有再开一个，不会重复花钱。",
      action: "看看正在做的那一个，等它做完。",
    },
    still_running: {
      what: "这个任务还在做。",
      impact: "没有别的改动。",
      action: "等它做完，或者先取消它。",
    },
    already_ended: {
      what: "这个任务已经结束了。",
      impact: "什么都没有改动，已经交出来的都在。",
      action: "看看现在的任务，需要的话另开一个。",
    },
    plan_moved: {
      what: "到点继续的安排刚刚变过。",
      impact: "刚才这一步没有做。",
      action: "看看任务现在怎么样，再决定。",
    },
    resend_unconfirmed: {
      what: "这件事以前发出去过，不知道对方收到没有。",
      impact: "还没有再发。再发一次，可能重复收费。",
      action: "先看看发送记录，同意了再重发。",
    },
    restored_unconfirmed: {
      what: "这是从备份恢复回来、当时没做完的，备份以后可能已经做过了。",
      impact: "还没有再发。再做一次，可能重复收费。",
      action: "看过说明、确定要做，再点一次。",
    },
    no_model: {
      what: "要用的这一档还没有配好模型。",
      impact: "任务没有开始，稿件没有动。",
      action: "到设置里配好模型，再开始。",
    },
    tool_missing: {
      what: "现在配的模型没有这个任务要用的能力。",
      impact: "任务没有开始，稿件没有动。",
      action: "到设置里换成用密钥接入的模型，再开始。",
    },
    choose_reread: {
      what: "上次审完以后，全书改动很大。",
      impact: "任务还没有开始，以前的结论都在。",
      action: "先选好：重新通读全书，还是沿用以前的结论、标明没有复核。",
    },
    nothing_to_do: {
      what: "选的范围里没有要做的。",
      impact: "任务没有开始，稿件没有动。",
      action: "换一个范围，或者选全书。",
    },
    draft_replaced: {
      what: "稿件已经换了新的一稿，这个任务做的是以前那一稿。",
      impact: "没有接着做，已经交出来的都在。",
      action: "按新的一稿另开一个任务。",
    },
    no_archive: {
      what: "写这一种要用到全书资料，这本书还没有。",
      impact: "任务没有开始，稿件没有动。",
      action: "先做一次全面审阅，再来写。",
    },
    no_search: {
      what: "还没有能用的联网搜索。",
      impact: "任务没有开始，什么也没有发出去。",
      action: "到设置里配好搜索服务，或者换一个自带搜索的模型。",
    },
    choose_skills: {
      what: "审阅方案里有几项技能停用了、删了，或者换过版本。",
      impact: "任务还没有开始。",
      action: "先选好这几项怎么办，再开始。",
    },
    address_unconfirmed: {
      what: "这个账号的网址是恢复或者导入带来的，还没有核对过。",
      impact: "任务没有开始，密钥和稿件都没有发过去。",
      action: "到设置里核对网址，再开始。",
    },
    tools_not_proven_off: {
      what: "这家官方客户端没有证明自带的工具全关掉了。",
      impact: "稿件没有发给它，任务没有开始。",
      action: "到设置里换用密钥接入的模型，或者换一家客户端。",
    },
    service_only: {
      what: "这件事由软件在空闲的时候自己做。",
      impact: "没有另外开始。",
      action: "不用处理；想关掉它，到设置里关。",
    },
  },
  DOCUMENT_REFUSED: {
    writing: {
      what: "这一篇正在写。",
      impact: "刚才的没有收下，正在写的不受影响。",
      action: "等它写完，再改或者再提要求。",
    },
    moved: {
      what: "这一篇已经有了更新的内容。",
      impact: "刚才的没有存进去，你写的文字还在窗口里。",
      action: "看看现在的样子，再决定怎么改。",
    },
    quote_not_found: {
      what: "有几处引的原文，在稿件里找不到。",
      impact: "没有交出去，文档还在。",
      action: "把这几处引文改对或者删掉，再来一次。",
    },
    spoiler: {
      what: "里面有会泄底的内容。",
      impact: "没有交出去，文档还在。",
      action: "把泄底的地方改掉，再来一次。",
    },
    risk_not_reviewed: {
      what: "还有高风险的地方没有复核。",
      impact: "结论没有改。",
      action: "先把高风险的看过、标上已复核，再定成推荐出版。",
    },
    from_old_version: {
      what: "这一篇是从旧版带过来的，只能看和导出。",
      impact: "没有改动。",
      action: "要接着写，就新写一篇。",
    },
    nothing_changed: {
      what: "这一篇没有新的手改。",
      impact: "没有另存一版。",
      action: "改过以后再存。",
    },
    in_package: {
      what: "这一篇进过交付包。",
      impact: "没有删除，文档还在。",
      action: "不想再看到它，就把它归档。",
    },
    entry_gone: {
      what: "要改的那一条已经不在了，可能合并过、拆开过，或者重写掉了。",
      impact: "刚才的没有存进去。",
      action: "看看现在的样子，再决定怎么改。",
    },
  },
  ASIDE_REFUSED: {
    source_changed: {
      what: "出了改稿以后，这段原文又改过。",
      impact: "改稿没有采用，稿件没有变。",
      action: "看看现在的原文；还想改，就对着它重新改一次。",
    },
    already_adopted: {
      what: "这份改稿已经采用过了。",
      impact: "没有重复采用，稿件没有变。",
      action: "想退回去，就撤销那一步。",
    },
    not_a_rewrite: {
      what: "这是一条回答，不是改稿。",
      impact: "稿件没有变。",
      action: "想改这段，就选中它，用“改这段”。",
    },
  },
  SETTINGS_REFUSED: {
    account_in_use: {
      what: "还有模型在用这个账号。",
      impact: "账号没有移除，设置没有变。",
      action: "先把用到它的那几档换成别的，再移除。",
    },
    unknown_route: {
      what: "选的模型不在能用的清单里。",
      impact: "设置没有变。",
      action: "重新选一个模型。",
    },
    bad_address: {
      what: "填的地址不对。",
      impact: "设置没有变。",
      action: "照服务商给的网址重新填一遍。",
    },
    service_in_use: {
      what: "这一家搜索服务还设着默认或者备用。",
      impact: "没有移除，设置没有变。",
      action: "先把默认和备用换成别的，再移除。",
    },
    unknown_service: {
      what: "选的搜索服务认不出来。",
      impact: "设置没有变。",
      action: "重新选一家。",
    },
    pool_differs: {
      what: "这几个账号不是同一家、同一种计费的，不能轮着用。",
      impact: "设置没有变。",
      action: "只把同一家、同样计费的账号放在一起。",
    },
    built_in: {
      what: "这一套是随软件带来的，不能改，也不能删。",
      impact: "原来的没有变。",
      action: "先另存一份，再改那一份。",
    },
    still_default: {
      what: "这一套正设成默认。",
      impact: "没有停用，也没有删除。",
      action: "先把默认换成别的，再来停用或者删除。",
    },
  },
  DELIVERY_REFUSED: {
    no_final: {
      what: "还没有设发稿的那一版。",
      impact: "交付包没有准备，稿件没有动。",
      action: "先设好发的是哪一版，再准备。",
    },
    nothing_chosen: {
      what: "一项也没有选。",
      impact: "交付包没有准备。",
      action: "选好要放进去的，再准备。",
    },
    spoiler: {
      what: "选进来的文档里有会泄底的内容。",
      impact: "交付包没有准备，什么也没有留下。",
      action: "把泄底的地方改掉，或者不放那一篇，再准备。",
    },
    changed: {
      what: "看过以后，稿件或者文档又变了。",
      impact: "交付包没有准备。",
      action: "把现在的内容重新看一遍，再准备。",
    },
    check_failed: {
      what: "有几处引文、人名或者数字和稿件对不上。",
      impact: "交付包没有准备，什么也没有留下。",
      action: "把对不上的几处改对，再准备。",
    },
  },
  MATERIAL_REFUSED: {
    scanned: {
      what: "这是扫描件，里面只有图，没有能读的字。",
      impact: "没有收进来，原来的文件没有动。",
      action: "找一份有文字的，或者先用别的软件认成文字，再收。",
    },
    garbled: {
      what: "读出来的多半是乱码。",
      impact: "没有收进来，原来的文件没有动。",
      action: "换一份文件，或者把文字复制出来，直接贴进来。",
    },
    damaged: {
      what: "这个文件不完整，或者已经损坏。",
      impact: "没有收进来，原来的文件没有动。",
      action: "换一份完整的文件。",
    },
    encrypted: {
      what: "这个文件设了密码。",
      impact: "没有收进来，原来的文件没有动。",
      action: "先去掉密码另存一份，再收那一份。",
    },
    too_large: {
      what: "这个文件太大。",
      impact: "没有收进来，原来的文件没有动。",
      action: "分成几个文件，再一个个收。",
    },
    unsupported: {
      what: "认不出这是哪一种文件。",
      impact: "没有收进来，原来的文件没有动。",
      action: "换成文档、电子书或者纯文字的文件。",
    },
    empty: {
      what: "这个文件里没有文字。",
      impact: "没有收进来，原来的文件没有动。",
      action: "换一个文件。",
    },
  },
  SKILL_REFUSED: {
    not_seen: {
      what: "标出来要你看的，还有几处没有看过。",
      impact: "没有存，草稿还在。",
      action: "把标出来的都看一遍，再存。",
    },
    built_in: {
      what: "这一项是随软件带来的，不能改，也不能删。",
      impact: "原来的没有变。",
      action: "先抄一份，再改抄的那一份。",
    },
    name_taken: {
      what: "已经有一项同名的技能。",
      impact: "没有存，草稿还在。",
      action: "换一个名字再存。",
    },
    not_valid: {
      what: "这一项缺名字或者说明，或者要做技能不准做的事。",
      impact: "没有存，草稿还在。",
      action: "照草稿上写的几处改好，再存。",
    },
    not_text: {
      what: "里面没有能读的文字。",
      impact: "没有收进来。",
      action: "换一份有文字说明的。",
    },
    too_large: {
      what: "这一份太大。",
      impact: "没有收进来。",
      action: "只留下说明文字，再收一次。",
    },
    bad_address: {
      what: "这不是公开的代码托管网址。",
      impact: "没有去取，什么也没有发出去。",
      action: "换一个公开的网址，或者先下载下来，从文件收。",
    },
    not_reached: {
      what: "那个网址连不上，或者里面没有东西。",
      impact: "没有收进来。",
      action: "看看网络和网址，再试一次；也可以先下载下来，从文件收。",
    },
    needs_answer: {
      what: "草稿里还有一个问题等你回答。",
      impact: "没有存，草稿还在。",
      action: "先答那个问题，再存。",
    },
  },
  LEARNING_REFUSED: {
    already_decided: {
      what: "这一条已经处理过了，或者已经收回了。",
      impact: "什么都没有改动。",
      action: "看看现在的清单。",
    },
    off: {
      what: "学习关着，或者这本书设成了不学。",
      impact: "什么都没有改动。",
      action: "要用的话，先把学习打开。",
    },
  },
  RELEASE_REFUSED: {
    expired: {
      what: "这张升级卡过期了。",
      impact: "没有换，现在用的不变。",
      action: "重新对照一次，再决定。",
    },
    moved: {
      what: "看过以后，现在用的已经换过了。",
      impact: "没有换，现在用的不变。",
      action: "看看现在用的是哪一版，再决定。",
    },
    needs_grant: {
      what: "要另外同意的几样，还没有都同意。",
      impact: "没有换，现在用的不变。",
      action: "逐样看过，都同意了再批准。",
    },
    not_compared: {
      what: "还没有对照过，或者对照的样本不够。",
      impact: "没有换，现在用的不变。",
      action: "先做一次对照，再决定。",
    },
    nothing_before: {
      what: "没有更早的一版可以退回去。",
      impact: "现在用的不变。",
      action: "可以退回随软件带来的，或者先停用。",
    },
  },
  SERIES_REFUSED: {
    in_another: {
      what: "这本书已经在别的书系里，一本书只能在一个书系。",
      impact: "没有加进来，两个书系都没有变。",
      action: "先把它从那个书系移出来，再加。",
    },
    not_a_member: {
      what: "这本书已经不在这个书系里。",
      impact: "书系没有变。",
      action: "看看现在有哪几卷，再做一次。",
    },
    no_text: {
      what: "这一卷没有稿件，只有以前的资料。",
      impact: "没有做，书系没有变。",
      action: "先导入这一卷的稿件。",
    },
    volume_taken: {
      what: "这个卷次已经有一卷了。",
      impact: "书系没有变。",
      action: "换一个卷次，或者先改那一卷的。",
    },
    not_final: {
      what: "两卷都还在编，谁也不能当依据。",
      impact: "没有定，两处都还在清单里。",
      action: "等其中一卷定稿，再来处理。",
    },
  },
  RETURNED_REFUSED: {
    same_file: {
      what: "这份返稿以前收过，就是已经有的那一稿。",
      impact: "没有再收一稿，稿件没有动。",
      action: "换一份文件，或者去看那一稿。",
    },
    history_not_confirmed: {
      what: "收下返稿以后，以前的改动就不能一步步撤销了，这一点还没有确认。",
      impact: "没有收，稿件没有动。",
      action: "看过说明，确认以后再收。",
    },
    nothing_before: {
      what: "这本书还没有稿件，没有可以比的。",
      impact: "没有收，什么都没有改动。",
      action: "选对那本书；第一稿请用导入。",
    },
  },
  CLIENT_REFUSED: {
    busy: {
      what: "还有任务正在用这个官方客户端。",
      impact: "没有动它，任务照常做。",
      action: "等任务做完，再来一次。",
    },
    not_installed: {
      what: "这台电脑上没有装这个官方客户端。",
      impact: "什么都没有改动。",
      action: "先装好它，再来一次。",
    },
    not_signed_in: {
      what: "这个官方客户端还没有登录。",
      impact: "什么都没有改动。",
      action: "先登录，再来一次。",
    },
    signed_in_changed: {
      what: "官方客户端现在登录的，不是原来那个账号。",
      impact: "先停住了，没有用它发送。",
      action: "看看是不是你要用的账号，再重新登记。",
    },
    already_signing_in: {
      what: "已经有一个登录在等着。",
      impact: "没有再开一个。",
      action: "先把那一个登完，或者取消它。",
    },
    plan_changed: {
      what: "看过以后，要做的事变了。",
      impact: "没有安装，这台电脑没有变。",
      action: "重新看一遍要做什么，再开始。",
    },
    by_hand: {
      what: "这台电脑上的这一种，软件不能替你装。",
      impact: "没有安装，这台电脑没有变。",
      action: "照页面上写的办法，自己装好。",
    },
    failed: {
      what: "官方客户端自己没有做成。",
      impact: "软件里的设置没有变。",
      action: "看看它说了什么，再试一次。",
    },
    too_old: {
      what: "这个官方客户端的版本太旧，不能用。",
      impact: "没有用它发送。",
      action: "先升级，再来一次。",
    },
  },
  INSPECT_REFUSED: {
    developer_off: {
      what: "这些内容要打开开发者模式才看得到。",
      impact: "什么都没有改动。",
      action: "要看的话，到设置里打开开发者模式。",
    },
  },
  TALK_REFUSED: {
    running: {
      what: "上一句还在做。",
      impact: "这一句没有开始，写的字还在。",
      action: "等上一句做完，或者先停下它。",
    },
    archived: {
      what: "这段对话收起来了。",
      impact: "这一句没有开始。",
      action: "先把它重新打开，或者另开一段。",
    },
    already_settled: {
      what: "这几条已经处理过了。",
      impact: "稿件没有变。",
      action: "看看现在的建议。",
    },
    source_changed: {
      what: "这条建议对着的原文，后来又改过。",
      impact: "没有采用，稿件没有变。",
      action: "看看现在的原文，需要的话再问一次。",
    },
  },
};

export function errorText(error: ServiceError): ErrorText {
  // 导入停下的原因和下一步由导入那一边说好了送来，这里只补一句影响。
  if (error.code === "LEGACY_IMPORT") {
    const { why, next } = error.reason;
    return { ...ERROR_TEXTS.LEGACY_IMPORT.stopped, what: why, action: next };
  }
  const texts: Record<string, ErrorText> = ERROR_TEXTS[error.code];
  return texts[error.reason.kind]!;
}
