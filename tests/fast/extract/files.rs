//! 现拼的样本：PDF 字节、压缩包、自拟的段落。

use std::io::{Cursor, Read as _, Write as _};

use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const DIGITS: [char; 10] = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const FILL: &str = "天色将晚河面起雾老船工收了缆绳把灯挂在桅杆上问岸边的人今夜可还要过渡那人只摇了摇头说等明日再走不迟";

/// 自拟的一段：“第零零一段……。”，`length` 个字上下。
pub fn para(n: usize, length: usize) -> String {
    let fill: Vec<char> = FILL.chars().collect();
    let mut out: String = format!(
        "第{}{}{}段",
        DIGITS[n / 100 % 10],
        DIGITS[n / 10 % 10],
        DIGITS[n % 10]
    );
    for i in 0..length.saturating_sub(5) {
        out.push(fill[(n * 7 + i) % fill.len()]);
    }
    out.push('。');
    out
}

/// 段落排成行：首行缩两个字。返回（这行缩几个字, 文字）。
pub fn lines(paragraphs: &[String], across: usize) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    for paragraph in paragraphs {
        let mut rest: Vec<char> = paragraph.chars().collect();
        let mut indent = 2;
        while !rest.is_empty() {
            let take = (across - indent).min(rest.len());
            out.push((indent, rest.drain(..take).collect()));
            indent = 0;
        }
    }
    out
}

pub fn hex(text: &str) -> String {
    text.encode_utf16().map(|u| format!("{u:04x}")).collect()
}

/// 横排中文（不嵌字体的国标预置编码）。
pub fn cn(x: f32, y: f32, size: f32, text: &str) -> String {
    format!(
        "BT /F1 {size} Tf 1 0 0 1 {x} {y} Tm <{}> Tj ET\n",
        hex(text)
    )
}

/// 竖排书写方式：`(x, y)` 是这一列顶上的中点。
pub fn down(x: f32, y: f32, size: f32, text: &str) -> String {
    format!(
        "BT /F2 {size} Tf 1 0 0 1 {x} {y} Tm <{}> Tj ET\n",
        hex(text)
    )
}

pub fn en(x: f32, y: f32, size: f32, text: &str) -> String {
    format!("BT /F3 {size} Tf 1 0 0 1 {x} {y} Tm ({text}) Tj ET\n")
}

/// 一栏横排：从 `top` 往下，返回绘制指令。
pub fn column(x: f32, top: f32, leading: f32, lines: &[(usize, String)]) -> Vec<String> {
    lines
        .iter()
        .enumerate()
        .map(|(row, (indent, text))| {
            cn(
                x + *indent as f32 * 12.0,
                top - row as f32 * leading,
                12.0,
                text,
            )
        })
        .collect()
}

#[derive(Default)]
pub struct Page {
    pub content: String,
    /// 盖住整页的一张图。
    pub image: bool,
    pub image_transform: Option<[i32; 6]>,
    pub image_after_text: bool,
    pub rotate: u16,
    /// 页里画一次的表单的内容。
    pub form: Option<Vec<u8>>,
    /// 表单是不是压过的。
    pub deflated: bool,
}

impl From<String> for Page {
    fn from(content: String) -> Self {
        Self {
            content,
            ..Self::default()
        }
    }
}

fn stream(dictionary: &str, data: &[u8]) -> Vec<u8> {
    let mut out = format!("<<{dictionary}/Length {}>>stream\n", data.len()).into_bytes();
    out.extend_from_slice(data);
    out.extend_from_slice(b"\nendstream");
    out
}

/// zlib 包着的 deflate，借压缩包的库来压。
pub fn deflate(data: &[u8]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    writer
        .start_file("a", SimpleFileOptions::default())
        .unwrap();
    writer.write_all(data).unwrap();
    let mut archive = ZipArchive::new(writer.finish().unwrap()).unwrap();
    let mut raw = Vec::new();
    archive
        .by_index_raw(0)
        .unwrap()
        .read_to_end(&mut raw)
        .unwrap();
    let (mut a, mut b) = (1u32, 0u32);
    for &byte in data {
        a = (a + u32::from(byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    let mut out = vec![0x78, 0x9c];
    out.extend(raw);
    out.extend(((b << 16) | a).to_be_bytes());
    out
}

pub fn pdf(pages: Vec<Page>) -> Vec<u8> {
    pdf_with(pages, "")
}

/// `trailer` 是尾部字典里另加的项。
pub fn pdf_with(pages: Vec<Page>, trailer: &str) -> Vec<u8> {
    let system = "/CIDSystemInfo<</Registry(Adobe)/Ordering(GB1)/Supplement 4>>";
    let mut objects: Vec<Vec<u8>> = vec![
        b"<</Type/Catalog/Pages 2 0 R>>".to_vec(),
        Vec::new(),
        b"<</Type/Font/Subtype/Type0/BaseFont/STSong-Light/Encoding/UniGB-UCS2-H/DescendantFonts[5 0 R]>>".to_vec(),
        b"<</Type/Font/Subtype/Type0/BaseFont/STSong-Light/Encoding/UniGB-UCS2-V/DescendantFonts[5 0 R]>>".to_vec(),
        format!("<</Type/Font/Subtype/CIDFontType0/BaseFont/STSong-Light{system}/FontDescriptor 6 0 R/DW 1000>>").into_bytes(),
        b"<</Type/FontDescriptor/FontName/STSong-Light/Flags 6/FontBBox[-25 -254 1000 880]/ItalicAngle 0/Ascent 880/Descent -120/CapHeight 880/StemV 93>>".to_vec(),
        b"<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>".to_vec(),
        stream(
            "/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8",
            &[0x80],
        ),
        // 没有字符对照表、又没有预置编码：读不回原字。
        b"<</Type/Font/Subtype/Type0/BaseFont/Nameless/Encoding/Identity-H/DescendantFonts[10 0 R]>>".to_vec(),
        b"<</Type/Font/Subtype/CIDFontType2/BaseFont/Nameless/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/FontDescriptor 6 0 R/DW 1000>>".to_vec(),
    ];
    let mut kids = String::new();
    for page in pages {
        let mut content = page.content;
        let mut xobjects = String::new();
        if page.image {
            let [a, b, c, d, x, y] = page.image_transform.unwrap_or([420, 0, 0, 595, 0, 0]);
            let drawing = format!("q {a} {b} {c} {d} {x} {y} cm /Im0 Do Q\n");
            if page.image_after_text {
                content.push_str(&drawing);
            } else {
                content.insert_str(0, &drawing);
            }
            xobjects.push_str("/Im0 8 0 R");
        }
        if let Some(form) = page.form {
            let filter = if page.deflated {
                "/Filter/FlateDecode"
            } else {
                ""
            };
            objects.push(stream(
                &format!("/Type/XObject/Subtype/Form/BBox[0 0 420 595]/Resources<</Font<</F1 3 0 R>>>>{filter}"),
                &form,
            ));
            xobjects.push_str(&format!("/Fm0 {} 0 R", objects.len()));
            content.push_str("/Fm0 Do\n");
        }
        objects.push(stream("", content.as_bytes()));
        let contents = objects.len();
        objects.push(
            format!(
                "<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 595]/Rotate {}/Contents {contents} 0 R/Resources<</Font<</F1 3 0 R/F2 4 0 R/F3 7 0 R/F4 9 0 R>>/XObject<<{xobjects}>>>>>>",
                page.rotate
            )
            .into_bytes(),
        );
        kids.push_str(&format!("{} 0 R ", objects.len()));
    }
    let count = kids.matches(" R ").count();
    objects[1] = format!("<</Type/Pages/Kids[{kids}]/Count {count}>>").into_bytes();
    let mut file = b"%PDF-1.5\n".to_vec();
    let mut at = Vec::new();
    for (number, object) in objects.iter().enumerate() {
        at.push(file.len());
        file.extend(format!("{} 0 obj", number + 1).into_bytes());
        file.extend_from_slice(object);
        file.extend_from_slice(b"endobj\n");
    }
    let xref = file.len();
    let size = objects.len() + 1;
    file.extend(format!("xref\n0 {size}\n0000000000 65535 f \n").into_bytes());
    for offset in at {
        file.extend(format!("{offset:010} 00000 n \n").into_bytes());
    }
    file.extend(
        format!("trailer<</Size {size}/Root 1 0 R{trailer}>>\nstartxref\n{xref}\n%%EOF")
            .into_bytes(),
    );
    file
}

/// 只有一页文字的 PDF。
pub fn one(content: Vec<String>) -> Vec<u8> {
    pdf(vec![content.concat().into()])
}

/// 第 188 条的三份对照。页宽 420，分行时每行最多 32 字，右端在 402。
pub fn page_boundary_samples(text: &str) -> [Vec<u8>; 3] {
    assert_eq!(text.chars().count(), 81);
    let rows: Vec<_> = text
        .chars()
        .collect::<Vec<_>>()
        .chunks(32)
        .map(|row| (0, row.iter().collect()))
        .collect();
    let wrapped = column(18.0, 500.0, 20.0, &rows).concat();
    // 裁剪框只让首行露出。后两行仍画在页内，和正常排版逐字同位。
    let clipped = format!("q 0 495 420 100 re W n\n{wrapped}Q\n");
    // 单行时第 32 字从 412 开始，第 33 字从 424 开始，完全在页外。
    let overflow = cn(40.0, 500.0, 12.0, text);
    [wrapped, overflow, clipped].map(|content| one(vec![content]))
}

pub fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in entries {
        let method = if *name == "mimetype" {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        writer
            .start_file(
                *name,
                SimpleFileOptions::default().compression_method(method),
            )
            .unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap().into_inner()
}
