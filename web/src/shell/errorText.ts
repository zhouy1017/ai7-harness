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
  },
  OUTCOME_UNKNOWN: {
    no_receipt: {
      what: "还不知道刚才的修改存上了没有。",
      impact: "可能已经存上，也可能没有。",
      action: "点“查一下结果”。不会重复保存。",
    },
  },
  NOT_IMPLEMENTED: {
    stub: {
      what: "这个功能还没有做好。",
      impact: "什么都没有改动。",
      action: "先用别的功能。",
    },
  },
};

export function errorText(error: ServiceError): ErrorText {
  const texts: Record<string, ErrorText> = ERROR_TEXTS[error.code];
  return texts[error.reason.kind]!;
}
