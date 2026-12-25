import type { BackupDamage } from "../../generated/BackupDamage";
import type { BackupResult } from "../../generated/BackupResult";
import type { BackupWhy } from "../../generated/BackupWhy";
import type { CheckedBackup } from "../../generated/CheckedBackup";
import type { ServiceError } from "../../generated/ServiceError";
import { errorText } from "../../shell/errorText";
import { Running, useData } from "./pieces";

const WHY: Record<BackupWhy, string> = {
  missing: "文件不见了",
  unreadable: "读不出来",
  digest_mismatch: "内容和原来的不一样了",
  corrupt: "已经损坏",
};

/** 写备份和核对备份。恢复与合并在书库页做。 */
export function Backup() {
  const { app, session, state, ready } = useData();
  const writing = state.write?.job.at === "busy";
  const verifying = state.verify?.job.at === "busy";

  const write = async (to: string, damaged: boolean): Promise<void> => {
    session.remember({ to });
    await session.run("backup.write", () =>
      app.client.act({
        name: "backup.write",
        params: { scope: { kind: "library" }, to, back_up_damaged: damaged },
      }),
    );
  };
  const verify = async (path: string): Promise<void> => {
    session.remember({ package: path });
    await session.run("backup.verify", () =>
      app.client.act({ name: "backup.verify", params: { package: path } }),
    );
  };
  const chooseWhere = async (): Promise<void> => {
    try {
      const picked = await app.host.pickSave("package", fileName(new Date()));
      if (picked) await write(picked.path, false);
    } catch (caught) {
      app.fail(caught);
    }
  };
  const choosePackage = async (): Promise<void> => {
    try {
      const picked = await app.host.pickFile("package");
      if (picked) await verify(picked.path);
    } catch (caught) {
      app.fail(caught);
    }
  };
  const { to } = session.places;

  return (
    <section class="ai7-data" aria-labelledby="ai7-backup">
      <h2 id="ai7-backup">备份</h2>
      <p>把整个书库存成一个备份包。核对备份是看一个备份包有没有损坏。</p>
      <button
        type="button"
        class="primary"
        disabled={!ready || writing}
        onClick={() => void chooseWhere()}
      >
        写备份
      </button>
      <button
        type="button"
        disabled={!ready || verifying}
        onClick={() => void choosePackage()}
      >
        核对备份
      </button>
      <div aria-live="polite">
        <Writing
          again={() => to && void write(to, true)}
          check={() => to && void verify(to)}
        />
        <Verifying />
      </div>
    </section>
  );
}

function Writing({ again, check }: { again(): void; check(): void }) {
  const { session, state, ready } = useData();
  const slot = state.write;
  if (slot?.kind !== "backup.write") return null;
  const { job } = slot;
  const { to } = session.places;
  if (job.at === "busy") return <Running words="正在写备份" one={job.one} />;
  if (job.at === "done") {
    return (
      <Written
        result={job.value}
        to={to}
        ready={ready}
        again={again}
        drop={() => session.clear("write")}
      />
    );
  }
  if (job.at === "stopped") return <p>停下了，这次没有写出备份。</p>;
  const unknown = job.at === "lost" || job.error.code === "OUTCOME_UNKNOWN";
  if (unknown) {
    return (
      <div class="ai7-attention">
        <p>
          和后台服务的连接断过，还不知道备份写好了没有。
          {to && `要写的文件是：${to}。`}
        </p>
        {to && (
          <>
            <p>
              可以核对这个文件。核对通过以后，再看看做备份的时间是不是刚才。
            </p>
            <button type="button" disabled={!ready} onClick={check}>
              核对这个文件
            </button>
          </>
        )}
      </div>
    );
  }
  return <p class="ai7-attention">{writeFailed(job.error)}</p>;
}

function writeFailed(error: ServiceError): string {
  if (error.code === "CANCELLED") return "停下了，这次没有写出备份。";
  if (error.code === "STORAGE_FAILED") {
    const { reason } = error;
    if (reason.kind === "disk_low") {
      return `磁盘空间不够：大约需要 ${reason.needed_mb} MB，现在只剩 ${reason.free_mb} MB。备份没有写出来。请清理一下磁盘，或者换个地方存。`;
    }
    if (reason.kind === "nothing_written") {
      return "备份没有写成。请看看要存的地方还在不在、能不能存文件、空间够不够，或者换个地方存。";
    }
  }
  return words(error);
}

function words(error: ServiceError): string {
  const { what, impact, action } = errorText(error);
  return what + impact + action;
}

function Written({
  result,
  to,
  ready,
  again,
  drop,
}: {
  result: BackupResult;
  to: string | undefined;
  ready: boolean;
  again(): void;
  drop(): void;
}) {
  if (result.result === "damaged") {
    return (
      <div class="ai7-attention">
        <p>有些内容坏了，备份还没有写。下面这些带不上：</p>
        <Damage all={result.missing} fate="带不上" />
        {to ? (
          <button
            type="button"
            class="primary"
            disabled={!ready}
            onClick={again}
          >
            备份其余的
          </button>
        ) : (
          <p>要备份其余的，请再点一次“写备份”。</p>
        )}
        <button type="button" onClick={drop}>
          先停下
        </button>
      </div>
    );
  }
  const short = result.missing.length > 0;
  return (
    <div class={short ? "ai7-attention" : undefined}>
      <p>
        {short ? "备份写好了，但是缺了下面这些。" : "备份写好了。"}
        里面有 {result.books} 本书。
      </p>
      {to && <p class="ai7-path">放在：{to}</p>}
      {short && <Damage all={result.missing} fate="没有带上" />}
    </div>
  );
}

function Damage({ all, fate }: { all: BackupDamage[]; fate: string }) {
  return (
    <ul>
      {all.map((one, index) => (
        <li key={index}>
          {one.what === "book"
            ? `《${one.book.title}》整本${fate}：${WHY[one.why]}`
            : `${one.books.map(({ title }) => `《${title}》`).join("")}的 Word 原件${fate}：${WHY[one.why]}`}
        </li>
      ))}
    </ul>
  );
}

function Verifying() {
  const { session, state } = useData();
  const slot = state.verify;
  if (slot?.kind !== "backup.verify") return null;
  const { job } = slot;
  if (job.at === "busy") {
    return <Running words="正在核对备份包" one={job.one} />;
  }
  if (job.at === "done") {
    return <Checked found={job.value} path={session.places.package} />;
  }
  const unfinished =
    job.at !== "failed" || job.error.code === "OUTCOME_UNKNOWN";
  if (unfinished || job.error.code === "CANCELLED") {
    return <p>这次没有核对完，还不知道这份备份包好不好。请再核对一次。</p>;
  }
  return <p class="ai7-attention">{words(job.error)}</p>;
}

function Checked({
  found,
  path,
}: {
  found: CheckedBackup;
  path: string | undefined;
}) {
  return (
    <div>
      <p>
        核对完了，这份备份包没有发现损坏。它做于{" "}
        {new Date(found.created_at * 1000).toLocaleString("zh-CN")}，
        {found.scope.kind === "library" ? "是整个书库的备份" : "只备份了一本书"}
        ，里面有 {found.books.length} 本书。
      </p>
      {path && <p class="ai7-path">文件：{path}</p>}
      <ul>
        {found.books.map(({ id, title }) => (
          <li key={id}>《{title}》</li>
        ))}
      </ul>
      {found.missing.length > 0 && (
        <div class="ai7-attention">
          <p>做这份备份时，下面这些已经坏了，不在里面：</p>
          <Damage all={found.missing} fate="没有带上" />
        </div>
      )}
    </div>
  );
}

function fileName(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `AI7备份-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}.zip`;
}
