"""生成本目录的 Word 样例。文字全部自拟。用法：python make.py（结果每次相同，之后要更新 sources.json）"""

import base64
import struct
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006"
PACKAGE = "http://schemas.openxmlformats.org/package/2006"
MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml"
NAMESPACES = " ".join([
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
    f'xmlns:r="{OFFICE}/relationships"',
    f'xmlns:m="{OFFICE}/math"',
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
    'xmlns:v="urn:schemas-microsoft-com:vml"',
    'xmlns:o="urn:schemas-microsoft-com:office:office"',
    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"',
    'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"',
])
WHEN = 'w:date="2026-01-01T00:00:00Z"'
AUTHOR = f'w:author="样例作者" {WHEN}'
EDITOR = f'w:author="样例编辑" {WHEN}'
PIXEL = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")


def text(words, props="", tag="t"):
    return f'<w:r>{f"<w:rPr>{props}</w:rPr>" if props else ""}<w:{tag} xml:space="preserve">{words}</w:{tag}></w:r>'


def para(*inner, style="", props=""):
    style = f'<w:pStyle w:val="{style}"/>' if style else ""
    head = f"<w:pPr>{style}{props}</w:pPr>" if style or props else ""
    return f"<w:p>{head}{''.join(inner)}</w:p>"


def ins(number, *inner, by=EDITOR):
    return f'<w:ins w:id="{number}" {by}>{"".join(inner)}</w:ins>'


def cut(number, words, by=EDITOR):
    return f'<w:del w:id="{number}" {by}>{text(words, tag="delText")}</w:del>'


def field(instruction, shown):
    return (f'<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> {instruction} </w:instrText></w:r>'
            f'<w:r><w:fldChar w:fldCharType="separate"/></w:r>{text(shown)}<w:r><w:fldChar w:fldCharType="end"/></w:r>')


def comment(number, words, who="样例编辑"):
    return f'<w:comment w:id="{number}" w:author="{who}" {WHEN} w:initials="样"><w:p w14:paraId="0000000{number + 1}">{text(words)}</w:p></w:comment>'


def comment_start(number):
    return f'<w:commentRangeStart w:id="{number}"/>'


def comment_end(number):
    return f'<w:commentRangeEnd w:id="{number}"/><w:r><w:commentReference w:id="{number}"/></w:r>'


def xml(root, inner, extra=""):
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<{root} {extra or NAMESPACES}>{inner}</{root}>'


STYLES = "".join([
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>',
    '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/></w:style>',
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>',
    '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>',
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="YinWen"><w:name w:val="引文"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="420"/></w:pPr></w:style>',
    '<w:style w:type="character" w:customStyle="1" w:styleId="ShuMing"><w:name w:val="书名"/><w:rPr><w:i/></w:rPr></w:style>',
])
CONTENT_TYPES = {"styles": "styles", "numbering": "numbering", "footnotes": "footnotes", "endnotes": "endnotes",
                 "comments": "comments", "header1": "header", "footer1": "footer"}


def document(body):
    return xml("w:document", f"<w:body>{body}</w:body>")


def package(name, body, parts=None, relationships="", types="", main=f"{MIME}.document.main+xml"):
    """把正文和各部件写成一个 docx。parts：word/ 下的部件名到内容。"""
    parts = {"styles.xml": xml("w:styles", STYLES), **(parts or {})}
    overrides = f'<Override PartName="/word/document.xml" ContentType="{main}"/>' + types
    links = relationships
    for part in parts:
        kind = CONTENT_TYPES.get(part.removesuffix(".xml"))
        if kind:
            overrides += f'<Override PartName="/word/{part}" ContentType="{MIME}.{kind}+xml"/>'
            links += f'<Relationship Id="r_{part[:-4]}" Type="{OFFICE}/relationships/{kind}" Target="{part}"/>'
    files = {
        "[Content_Types].xml": xml("Types", '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                                   '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
                                   f'{overrides}',
                                   f'xmlns="{PACKAGE}/content-types"'),
        "_rels/.rels": xml("Relationships", f'<Relationship Id="rDoc" Type="{OFFICE}/relationships/officeDocument" Target="word/document.xml"/>',
                           f'xmlns="{PACKAGE}/relationships"'),
        "word/_rels/document.xml.rels": xml("Relationships", links, f'xmlns="{PACKAGE}/relationships"'),
        "word/document.xml": body,
        **{f"word/{part}": content for part, content in parts.items()},
    }
    with zipfile.ZipFile(HERE / name, "w") as archive:
        for path, content in files.items():
            info = zipfile.ZipInfo(path, (2026, 1, 1, 0, 0, 0))
            info.create_system, info.compress_type = 3, zipfile.ZIP_DEFLATED
            archive.writestr(info, content, compresslevel=9)


def revised():
    note_style = '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>'
    image = ('<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="码头示意图" descr="一个像素的占位图"/>'
             '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>'
             '<pic:nvPicPr><pic:cNvPr id="1" name="pixel.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rImage"/></pic:blipFill>'
             '<pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>')
    box = ('<w:r><w:pict><v:shape id="box1" style="width:200pt;height:40pt"><v:textbox><w:txbxContent>'
           f'{para(text("框里的字：风大勿近。"))}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>')
    cell = '<w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>'
    row = lambda one, two: f"<w:tr><w:tc>{cell}{para(text(one))}</w:tc><w:tc>{cell}{para(text(two))}</w:tc></w:tr>"
    page = '<w:pgSz w:w="{}" w:h="{}"{}/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/>'
    body = "".join([
        para(text("样例书"), style="Title"),
        para(text("第一章　码头"), style="Heading1"),
        para(text("清晨的码头上，"), text("老船工", "<w:b/>"), text("把"), text("缆绳", '<w:color w:val="336699"/>'),
             text("绕了三圈，嘴里念着"), text("行船旧闻", '<w:rStyle w:val="ShuMing"/>'), text("里的句子。")),
        para(text("潮水记得每一条船。"), style="YinWen"),
        para(text("灯塔建于光绪年间"), f'<w:r>{note_style}<w:footnoteReference w:id="2"/></w:r>', text("，后来重修过两次"),
             f'<w:r>{note_style}<w:endnoteReference w:id="2"/></w:r>', text("。")),
        # 批注 0 盖住一处删除加插入，跨四个文字片段；有回复。
        para(text("他"), comment_start(0), text("看了看"), cut(101, "表"), ins(102, text("怀表")), text("，差"), comment_end(0),
             comment_start(1), comment_end(1), text("一刻六点。")),
        # 批注 2 从上一段中间跨到下一段中间；已标为解决。
        para(text("第一条船"), comment_start(2), text("靠岸了。")),
        para(text("第二条船"), comment_end(2), text("还在雾里。")),
        para(text("雾散得很慢。")),
        # 段落标记被删除：接受后和下一段合成一段。
        para(text("他点起一袋烟，"), props=f'<w:rPr><w:del w:id="103" {EDITOR}/></w:rPr>'),
        para(text("等船都回来。")),
        # 整段插入，整段删除
        para(ins(104, text("孩子们跑过来问今天有没有鱼。", ), by=AUTHOR), props=f'<w:rPr><w:ins w:id="105" {AUTHOR}/></w:rPr>'),
        para(cut(106, "这一段是多余的。"), props=f'<w:rPr><w:del w:id="107" {EDITOR}/></w:rPr>'),
        # 移动：从这里移到下一节
        para('<w:moveFromRangeStart w:id="108" w:name="移动一" w:author="样例编辑" w:date="2026-01-01T00:00:00Z"/>'
             f'<w:moveFrom w:id="109" {EDITOR}>{text("缆绳是新换的。")}</w:moveFrom><w:moveFromRangeEnd w:id="108"/>', text("桐油的气味还在。")),
        para(text("第一节　归航"), style="Heading2"),
        para(text("傍晚船队回来。"),
             '<w:moveToRangeStart w:id="110" w:name="移动一" w:author="样例编辑" w:date="2026-01-01T00:00:00Z"/>'
             f'<w:moveTo w:id="111" {EDITOR}>{text("缆绳是新换的。")}</w:moveTo><w:moveToRangeEnd w:id="110"/>'),
        # 只改格式的修订
        para(text("这句话", f'<w:b/><w:rPrChange w:id="112" {EDITOR}><w:rPr/></w:rPrChange>'), text("只改了格式。"),
             props=f'<w:jc w:val="center"/><w:pPrChange w:id="113" {EDITOR}><w:pPr/></w:pPrChange>'),
        # 批注 3 的范围里有表情、组合字和扩展区汉字，按“字”数位置
        para(text("甲👩‍👩‍👧乙e\u0301丙"), comment_start(3), text("𠮷丁👍🏽"), comment_end(3), text("戊。")),
        para(text("带缆", '<w:em w:val="dot"/>'), '<w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>bó</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>泊</w:t></w:r></w:rubyBase></w:ruby></w:r>', text("船"),
             '<w:r><w:br/></w:r>', text("换行之后"), "<w:r><w:tab/></w:r>", text("制表之后。")),
        para(text("船有三种：")),
        *(para(text(words), props='<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>') for words in ("渔船", "货船")),
        para(text("见"), '<w:bookmarkStart w:id="1" w:name="码头"/>', text("码头"), '<w:bookmarkEnd w:id="1"/>', text("一节，或查"),
             f'<w:hyperlink r:id="rLink">{text("港务公告")}</w:hyperlink>', text("；本页第"), field("PAGE", "1"), text("页。")),
        f"<w:tbl><w:tblPr><w:tblW w:w=\"8000\" w:type=\"dxa\"/></w:tblPr><w:tblGrid><w:gridCol w:w=\"4000\"/><w:gridCol w:w=\"4000\"/></w:tblGrid>{row('船名', '归港')}{row('顺风号', '六点')}</w:tbl>",
        para(image),
        para(text("图一　码头示意图")),
        para(text("岸边立着牌子。"), box),
        para(text("潮差为"), "<m:oMath><m:r><m:t>h=2a</m:t></m:r></m:oMath>", text("。")),
        f'<w:sdt><w:sdtPr><w:alias w:val="填写处"/><w:tag w:val="demo"/></w:sdtPr><w:sdtContent>{para(text("控件里的一段。"))}</w:sdtContent></w:sdt>',
        para(props=f'<w:sectPr><w:headerReference w:type="default" r:id="r_header1"/><w:footerReference w:type="default" r:id="r_footer1"/>{page.format(11906, 16838, "")}</w:sectPr>'),
        para(text("横排的一节。")),
        f'<w:sectPr>{page.format(16838, 11906, " w:orient=\"landscape\"")}</w:sectPr>',
    ])
    note = lambda kind, words: (f'<w:{kind} w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:{kind}>'
                                f'<w:{kind} w:type="continuationSeparator" w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:{kind}>'
                                f'<w:{kind} w:id="2"><w:p><w:r>{note_style}<w:{kind}Ref/></w:r>{text(words)}</w:p></w:{kind}>')
    extended = "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"
    package("revised.docx", document(body), {
        "numbering.xml": xml("w:numbering", '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>'
                             '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'),
        "footnotes.xml": xml("w:footnotes", note("footnote", "据自拟的县志。")),
        "endnotes.xml": xml("w:endnotes", note("endnote", "两次重修都没有留下图纸。")),
        "comments.xml": xml("w:comments", comment(0, "怀表还是手表？前文写过手表。") + comment(1, "是怀表，前文改了。", "样例作者") + comment(2, "两条船的先后要和下一章对上。")
                            + comment(3, "这个范围按字数是三个字。")),
        "commentsExtended.xml": xml("w15:commentsEx", '<w15:commentEx w15:paraId="00000001" w15:done="0"/><w15:commentEx w15:paraId="00000002" w15:paraIdParent="00000001" w15:done="0"/>'
                                    '<w15:commentEx w15:paraId="00000003" w15:done="1"/><w15:commentEx w15:paraId="00000004" w15:done="0"/>'),
        "header1.xml": xml("w:hdr", para(text("样例书　校样"))),
        "footer1.xml": xml("w:ftr", para(text("第"), field("PAGE", "1"), text("页"))),
        "media/pixel.png": PIXEL,
    }, relationships=f'<Relationship Id="rImage" Type="{OFFICE}/relationships/image" Target="media/pixel.png"/>'
       f'<Relationship Id="rLink" Type="{OFFICE}/relationships/hyperlink" Target="https://example.org/" TargetMode="External"/>'
       '<Relationship Id="rExtended" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>',
       types=f'<Override PartName="/word/commentsExtended.xml" ContentType="{extended}"/>')


def chapters():
    """章节划分：重号、缺章、空章、没有标题样式的标题、乱码。"""
    lines = [("样例书二", "Title"), ("第一章　出海", "Heading1"), ("天还没亮，船就出了港。", ""), ("第二章　起风", "Heading1"), ("风从东南来。", ""),
             ("第二章　收帆", "Heading1"), ("帆收得很慢。", ""), ("第四章　靠岸", "Heading1"), ("第五章　卸货", ""), ("鱼都卸在岸上，第五章里写过的那条也在。", ""),
             ("第六章　过秤", "Heading1"), ("秤杆翘得很高\ufffd\ufffd\ufffd。", "")]
    package("chapters.docx", document("".join(para(text(words), style=style) for words, style in lines)))


def point_comment():
    """批注没有范围，只有一个引用点。0.8.2 因为它拒绝整个文件，所以单独放一份。"""
    package("point-comment.docx", document(para(text("雾散得很慢"), '<w:r><w:commentReference w:id="0"/></w:r>', text("。"))),
            {"comments.xml": xml("w:comments", comment(0, "这里可以更具体。"))})


def compound(name, streams):
    """一个最小的复合文档（旧版 Word 和加密的 docx 都装在这种容器里）。每个流都不小于 4096 字节。"""
    sector, end, free = 512, 0xFFFFFFFE, 0xFFFFFFFF
    fat, data, entries = [0xFFFFFFFD, end], b"", []
    for stream, content in streams:
        count, start = -(-len(content) // sector), len(fat)
        fat += [*range(start + 1, start + count), end]
        data += content.ljust(count * sector, b"\0")
        entries.append((stream, 2, start, len(content)))
    def entry(title, kind, start, size, child=free, right=free):
        wide = (title + "\0").encode("utf-16-le")
        return wide.ljust(64, b"\0") + struct.pack("<HBBIII16xIQQIQ", len(wide), kind, 1, free, right, child, 0, 0, 0, start, size)
    directory = entry("Root Entry", 5, end, 0, child=1)
    for index, (title, kind, start, size) in enumerate(entries, 1):
        directory += entry(title, kind, start, size, right=index + 1 if index < len(entries) else free)
    directory = directory.ljust(sector, b"\0")
    header = (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 16
              + struct.pack("<HHHHH6xIIIIIIIIII", 0x3E, 3, 0xFFFE, 9, 6, 0, 1, 1, 0, 4096, end, 0, end, 0, 0) + struct.pack("<I", free) * 108)
    assert len(header) == sector and len(directory) == sector and len(fat) <= 128
    table = struct.pack(f"<{len(fat)}I", *fat) + struct.pack("<I", free) * (128 - len(fat))
    (HERE / name).write_bytes(header + table + directory + data)


def refused():
    plain = para(text("只有一段。"))
    # 外部实体：读了就会把本机文件带进正文
    entity = document(para("<w:r><w:t>&outside;</w:t></w:r>")).replace("<w:document", '<!DOCTYPE w:document [<!ENTITY outside SYSTEM "file:///outside.txt">]>\n<w:document', 1)
    package("external-entity.docx", entity)
    # 宏：正文照读，宏部件只认出来，不执行也不带进新库
    package("macro.docx", document(plain), {"vbaProject.bin": b"not a real macro project"},
            relationships='<Relationship Id="rMacro" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>',
            types='<Override PartName="/word/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/>',
            main="application/vnd.ms-word.document.macroEnabled.main+xml")
    # 嵌入的别种文件，例如 Excel 表格
    package("embedded-object.docx", document(para(text("嵌入的表格："), '<w:r><w:object><v:shape id="ole1"/><o:OLEObject Type="Embed" ProgID="Excel.Sheet.12" r:id="rObject"/></w:object></w:r>', text("就在上面。"))),
            {"embeddings/object1.bin": b"not a real spreadsheet"},
            relationships=f'<Relationship Id="rObject" Type="{OFFICE}/relationships/oleObject" Target="embeddings/object1.bin"/>',
            types='<Override PartName="/word/embeddings/object1.bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>')
    # 外来内容块：正文里只有一个引用，字在另一个部件里
    package("foreign-chunk.docx", document(para(text("前一段。")) + '<w:altChunk r:id="rChunk"/>' + para(text("后一段。"))),
            {"chunk1.html": "<p>外来内容块里的字。</p>"},
            relationships=f'<Relationship Id="rChunk" Type="{OFFICE}/relationships/aFChunk" Target="chunk1.html"/>',
            types='<Override PartName="/word/chunk1.html" ContentType="text/html"/>')
    # 解压后 200 MB
    package("oversized.docx", document(para(text(" " * (200 << 20)))))
    package("damaged.docx", document(plain))
    whole = (HERE / "damaged.docx").read_bytes()
    (HERE / "damaged.docx").write_bytes(whole[: len(whole) // 2])
    compound("encrypted.docx", [("EncryptedPackage", bytes(4096)), ("EncryptionInfo", bytes(4096))])
    compound("old-format.docx", [("WordDocument", b"\xec\xa5" + bytes(4094))])


revised()
chapters()
point_comment()
refused()
