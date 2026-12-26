"""不开窗口，直接向服务程序计时：打开书库、读一页、保存一个字、心跳。

按协议在标准输入输出上说话：4 字节大端长度，后面是这么多字节的 JSON，见 crates/ai7-protocol。
量的是从发出到收到，含进程之间传的时间，不含壳和页面。
"""

import json
import random
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile
from pathlib import Path
from xml.etree import ElementTree

# 每次改协议都会变，从源码里取，免得这里忘了跟着改。
PROTOCOL = int(re.search(r"PROTOCOL_VERSION: u32 = (\d+);",
                         (Path(__file__).parents[2] / "crates/ai7-protocol/src/lib.rs").read_text("utf-8"))[1])
STARTS = 10
SAVES = 40
# 自拟的句子，拼成任意长的合成稿。
SENTENCES = [
    "天刚亮，巷口的早点铺子就冒起了热气。", "她把信折好，放进抽屉最里面的一格。", "雨下了整整一夜，河水涨到了石阶上。",
    "老人慢慢站起来，朝窗外望了一眼。", "“你先回去，”他说，“明天我再来找你。”", "这件事过了很多年，镇上还有人提起。",
    "火车晚点了两个钟头，站台上只剩下几个人。", "账本上的数目对不上，谁也说不清是哪一天错的。",
]


W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
TYPES = "http://schemas.openxmlformats.org/package/2006"
OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml"
# 除了正文，一份 Word 文件还要有的几样。导入走正式的读文件程序，缺零件的打不开。
PARTS = {
    "[Content_Types].xml": f'<Types xmlns="{TYPES}/content-types">'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    f'<Override PartName="/word/document.xml" ContentType="{WORD}.document.main+xml"/>'
    f'<Override PartName="/word/styles.xml" ContentType="{WORD}.styles+xml"/></Types>',
    "_rels/.rels": f'<Relationships xmlns="{TYPES}/relationships">'
    f'<Relationship Id="rId1" Type="{OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/_rels/document.xml.rels": f'<Relationships xmlns="{TYPES}/relationships">'
    f'<Relationship Id="rId1" Type="{OFFICE}/styles" Target="styles.xml"/></Relationships>',
    "word/styles.xml": f'<w:styles xmlns:w="{W}"><w:style w:type="paragraph" w:default="1" w:styleId="a">'
    '<w:name w:val="Normal"/></w:style></w:styles>',
}


def synthetic(path, characters, length=370):
    """合成稿，一份完整的 .docx，每段约 `length` 字，不给就和公版长篇差不多。同样的字数每次都一样。"""
    pick = random.Random(characters)
    body, written = [], 0
    while written < characters:
        text = ""
        while len(text) < length:
            text += pick.choice(SENTENCES)
        text = text[: characters - written]
        body.append(f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>")
        written += len(text)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as out:
        for name, content in PARTS.items():
            out.writestr(name, content)
        out.writestr("word/document.xml", f'<w:document xmlns:w="{W}"><w:body>{"".join(body)}</w:body></w:document>')


def unpack(path):
    """解开一份合成稿：零件齐全、每一个都读得懂。返回正文各段。"""
    with zipfile.ZipFile(path) as archive:
        if broken := archive.testzip():
            raise ValueError(f"{broken} 解不开")
        if missing := {*PARTS, "word/document.xml"} - set(archive.namelist()):
            raise ValueError(f"缺 {sorted(missing)}")
        roots = {name: ElementTree.fromstring(archive.read(name)) for name in archive.namelist()}
    body = roots["word/document.xml"].find(f"{{{W}}}body")
    return ["".join(one.text or "" for one in paragraph.iter(f"{{{W}}}t")) for paragraph in body]


def self_test():
    """不开服务：四份合成稿的字数对、段长对、文件解得开，同样的要求两次一样。造的文件当场删掉。"""
    with tempfile.TemporaryDirectory() as folder:
        for characters in (100_000, 1_000_000):
            for length in (370, 45):
                path = Path(folder) / f"{characters}-{length}.docx"
                synthetic(path, characters, length)
                paragraphs = unpack(path)
                assert sum(map(len, paragraphs)) == characters, (characters, length, "字数不对")
                # 只有最后一段可以短。
                assert all(length <= len(one) < length + 30 for one in paragraphs[:-1]), (characters, length, "段长不对")
                synthetic(path, characters, length)
                assert unpack(path) == paragraphs, "两次造的不一样"
                path.unlink()
                print(f"{characters} 字、{len(paragraphs)} 段：解得开")


class Service:
    """开一个服务，握好手。`began` 是启动它的时刻。"""

    def __init__(self, program, data, book=None):
        command = [str(program), "--data-dir", str(data)] + (["--sample-book", str(book)] if book else [])
        self.began = time.perf_counter()
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.send({"type": "hello", "protocol": PROTOCOL, "client_version": "0.9.0"})
        if (first := self.receive()[0])["type"] != "welcome":
            raise RuntimeError(f"服务没有接上：{first['type']}")

    def send(self, message):
        body = json.dumps(message, ensure_ascii=False).encode()
        self.process.stdin.write(len(body).to_bytes(4, "big") + body)
        self.process.stdin.flush()

    def receive(self):
        head = self.process.stdout.read(4)
        if len(head) < 4:
            raise RuntimeError("服务断开了")
        size = int.from_bytes(head, "big")
        return json.loads(self.process.stdout.read(size)), size

    def call(self, call):
        """发一个请求，返回结果、用了几毫秒、应答多大。"""
        asked = str(uuid.uuid4())
        began = time.perf_counter()
        self.send({"type": "request", "id": asked, "timeout_ms": 60_000, "call": call})
        while True:
            message, size = self.receive()
            if message["type"] == "response" and message["id"] == asked:
                taken = (time.perf_counter() - began) * 1000
                outcome = message["outcome"]
                if outcome["status"] not in ("read", "written"):
                    raise RuntimeError(f"服务没有做成：{outcome.get('error', {}).get('code', outcome['status'])}")
                return outcome, taken, size

    def read(self, name, params=None):
        op = {"name": name} | ({"params": params} if params else {})
        return self.call({"mode": "read", "op": op})

    def ping(self):
        began = time.perf_counter()
        self.send({"type": "ping", "number": 1})
        while self.receive()[0]["type"] != "pong":
            pass
        return (time.perf_counter() - began) * 1000

    def usable(self):
        """书库能用了：书目读得出来。返回那部稿件，和从启动到现在的毫秒数。"""
        outcome, _, _ = self.read("library.books", {"search": None, "filter": {}, "order": "recent", "shelf": "in_use", "after": None})
        return outcome["data"]["value"]["items"][0]["manuscript"], (time.perf_counter() - self.began) * 1000

    def close(self):
        self.process.stdin.close()
        self.process.stdout.read()
        if self.process.wait(30):
            raise RuntimeError("服务没有正常退出")


def measure(program, maker, folder, book):
    """一本书的各项原始数字，都是毫秒，页大小是字节。书由开发版 `maker` 放进库里，正式版没有这个入口。"""
    shutil.rmtree(folder, ignore_errors=True)
    data = folder / "data"
    data.mkdir(parents=True)
    seen = {"start": [], "page": [], "bytes": [], "whole": [], "save": [], "ping": []}
    service = Service(maker, data, book)
    service.usable()
    service.close()

    for _ in range(STARTS):
        service = Service(program, data)
        manuscript, taken = service.usable()
        seen["start"].append(taken)
        service.close()

    service = Service(program, data)
    manuscript, _ = service.usable()
    for _ in range(5):
        paragraphs, whole = [], 0
        while True:
            outcome, taken, size = service.read("manuscript.paragraphs", {"manuscript": manuscript, "part": "body", "skip": len(paragraphs)})
            page = outcome["data"]["value"]
            paragraphs += page["paragraphs"]
            whole += taken
            seen["page"].append(taken)
            seen["bytes"].append(size)
            if len(paragraphs) >= page["total"]:
                break
        seen["whole"].append(whole)
    version = outcome["version"]
    for number in range(SAVES):
        # 分散在全书各处，每次加一个字。
        target = paragraphs[number * len(paragraphs) // SAVES]["id"]
        change = {"kind": "text", "paragraph": target, "start": 0, "end": 0, "text": "字", "before_anchors": False}
        op = {"name": "manuscript.commit_edit", "params": {"manuscript": manuscript, "base": version, "intent": str(uuid.uuid4()), "changes": [change]}}
        outcome, taken, _ = service.call({"mode": "write", "op": op, "write_id": str(uuid.uuid4())})
        version = outcome["receipt"]["changed"][0]["version"]
        seen["save"].append(taken)
        seen["ping"].append(service.ping())
    service.close()
    shutil.rmtree(folder, ignore_errors=True)
    return len(paragraphs), sum(len(one["text"]) for one in paragraphs), seen


if __name__ == "__main__":
    if sys.argv[1:] != ["self-test"]:
        print("用法：python tools/perf/service.py self-test", file=sys.stderr)
        sys.exit(64)
    sys.stdout.reconfigure(encoding="utf-8")
    self_test()
