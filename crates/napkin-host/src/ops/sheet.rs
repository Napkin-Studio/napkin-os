// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The rows of a spreadsheet (`.xlsx`, `.csv`, `.tsv`), so the agents read a
//! client's pricing schedule as they read a Word file or a PDF.
//!
//! Every row that holds something is one line that says where it is, so an
//! agent's quote of it can be found again: `Pricing, row 4: Marquee | 2 | 1200`
//! for a workbook, `Row 4: Marquee | 2 | 1200` for a `.csv` (which has one
//! sheet and no name). A cell keeps its place: an empty one between two others
//! is an empty place between two bars.
//!
//! An upload is untrusted, so nothing here runs or follows anything in it:
//!
//! - a formula is never worked out: the result the file was saved with is read,
//!   and a formula saved with no result says so;
//! - the XML is scanned for the few tags a sheet is made of. There is no XML
//!   library and no entity but the five XML names and character numbers, so
//!   a document type, an external entity or a link is never read;
//! - a part of the archive is unpacked to at most [`PART_MAX`] bytes and the
//!   workbook to [`BOOK_MAX`], whatever size the archive claims; sheets, rows,
//!   columns and a cell's length are capped. What a cap leaves out is said in
//!   the text, so an agent never takes part of a sheet for all of it.

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{Cursor, Read};

/// The most bytes one part of the archive is unpacked to.
const PART_MAX: u64 = 32 * 1024 * 1024;
/// The most bytes the whole workbook is unpacked to.
const BOOK_MAX: u64 = 96 * 1024 * 1024;
const SHEETS_MAX: usize = 50;
/// The most rows holding something read of one sheet.
const ROWS_MAX: usize = 5_000;
const COLS_MAX: usize = 100;
const CELL_MAX: usize = 1_000;

/// The rows of `bytes` as text, or None when it does not read as `kind`
/// ("xlsx", "csv" or "tsv") or holds nothing. `max` is the most characters
/// worth making: the caller cuts there.
pub fn text(kind: &str, bytes: &[u8], max: usize) -> Option<String> {
    let mut out = Out::new(max);
    match kind {
        "xlsx" => workbook(bytes, &mut out)?,
        "csv" => delimited(&decode(bytes), None, &mut out),
        "tsv" => delimited(&decode(bytes), Some('\t'), &mut out),
        _ => return None,
    }
    (out.rows > 0).then_some(out.text)
}

/// The lines made so far.
struct Out {
    text: String,
    chars: usize,
    max: usize,
    /// Rows written, of every sheet.
    rows: usize,
}

impl Out {
    fn new(max: usize) -> Self {
        Self {
            text: String::new(),
            chars: 0,
            max,
            rows: 0,
        }
    }
    fn full(&self) -> bool {
        self.chars > self.max
    }
    fn line(&mut self, line: &str) {
        self.chars += line.chars().count() + 1;
        self.text.push_str(line);
        self.text.push('\n');
    }
    fn row(&mut self, place: &str, cells: &[String]) {
        self.rows += 1;
        self.line(&format!("{place}: {}", cells.join(" | ")));
    }
}

/// A cell as one line: its white space run together, cut at [`CELL_MAX`].
fn cell_text(s: &str) -> String {
    let one = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= CELL_MAX {
        return one;
    }
    let mut cut: String = one.chars().take(CELL_MAX).collect();
    cut.push('…');
    cut
}

/// The row without the empty cells at its end; None when all are empty.
fn trimmed(cells: &mut Vec<String>) -> Option<&[String]> {
    while cells.last().is_some_and(String::is_empty) {
        cells.pop();
    }
    (!cells.is_empty()).then_some(cells.as_slice())
}

// ── .csv and .tsv ────────────────────────────────────────────────────────────

/// The file's words. Excel saves a `.csv` as UTF-8, UTF-16 (with its mark) or
/// the Windows Latin code page, where a £ or a € is one byte UTF-8 refuses.
fn decode(bytes: &[u8]) -> Cow<'_, str> {
    let utf16 = |b: &[u8], one: fn([u8; 2]) -> u16| {
        let units = b.chunks_exact(2).map(|p| one([p[0], p[1]]));
        char::decode_utf16(units)
            .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
            .collect::<String>()
    };
    match bytes {
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest),
        [0xFF, 0xFE, rest @ ..] => Cow::Owned(utf16(rest, u16::from_le_bytes)),
        [0xFE, 0xFF, rest @ ..] => Cow::Owned(utf16(rest, u16::from_be_bytes)),
        _ => match std::str::from_utf8(bytes) {
            Ok(s) => Cow::Borrowed(s),
            Err(_) => Cow::Owned(bytes.iter().map(|&b| windows_1252(b)).collect()),
        },
    }
}

fn windows_1252(b: u8) -> char {
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž',
        '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}',
        'ž', 'Ÿ',
    ];
    match b {
        0x80..=0x9F => HIGH[(b - 0x80) as usize],
        _ => b as char,
    }
}

/// What separates the cells: whichever of `,` `;` and tab the first line that
/// holds something has most of, outside quotes.
fn separator(s: &str) -> char {
    let (mut commas, mut semis, mut tabs, mut quoted) = (0, 0, 0, false);
    for c in s.trim_start().chars().take(20_000) {
        match c {
            '"' => quoted = !quoted,
            '\n' if !quoted => break,
            ',' if !quoted => commas += 1,
            ';' if !quoted => semis += 1,
            '\t' if !quoted => tabs += 1,
            _ => {}
        }
    }
    if tabs > commas && tabs >= semis {
        '\t'
    } else if semis > commas {
        ';'
    } else {
        ','
    }
}

/// A delimited file's rows (RFC 4180: a quoted cell may hold the separator, a
/// line break, or a quote written twice).
fn delimited(s: &str, sep: Option<char>, out: &mut Out) {
    let sep = sep.unwrap_or_else(|| separator(s));
    let mut cells: Vec<String> = Vec::new();
    let mut cell = String::new();
    let (mut quoted, mut n, mut kept, mut wide) = (false, 1usize, 0usize, false);
    let mut chars = s.chars().peekable();
    loop {
        let c = chars.next();
        match c {
            Some('"') if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                cell.push('"');
            }
            Some('"') if quoted => quoted = false,
            Some('"') if cell.trim().is_empty() => {
                cell.clear();
                quoted = true;
            }
            Some(c) if quoted => cell.push(c),
            Some('\r') if chars.peek() == Some(&'\n') => {}
            Some(c) if c == sep => push_cell(&mut cells, &mut cell, &mut wide),
            None | Some('\n') | Some('\r') => {
                push_cell(&mut cells, &mut cell, &mut wide);
                if let Some(cells) = trimmed(&mut cells) {
                    if kept == ROWS_MAX {
                        out.line(&format!("[Only the first {ROWS_MAX} rows were read]"));
                        break;
                    }
                    kept += 1;
                    out.row(&format!("Row {n}"), cells);
                }
                cells.clear();
                n += 1;
                if c.is_none() || out.full() {
                    break;
                }
            }
            Some(c) => cell.push(c),
        }
    }
    if wide {
        out.line(&format!("[Only the first {COLS_MAX} columns were read]"));
    }
}

fn push_cell(cells: &mut Vec<String>, cell: &mut String, wide: &mut bool) {
    if cells.len() < COLS_MAX {
        cells.push(cell_text(cell));
    } else if !cell.trim().is_empty() {
        *wide = true;
    }
    cell.clear();
}

// ── .xlsx ────────────────────────────────────────────────────────────────────

struct Book<'a> {
    zip: zip::ZipArchive<Cursor<&'a [u8]>>,
    /// Bytes that may still be unpacked.
    left: u64,
}

impl Book<'_> {
    /// One part of the archive, and whether a cap cut it short.
    fn part(&mut self, name: &str) -> Option<(String, bool)> {
        let limit = PART_MAX.min(self.left);
        let mut buf = Vec::new();
        let f = self.zip.by_name(name).ok()?;
        f.take(limit + 1).read_to_end(&mut buf).ok()?;
        let cut = buf.len() as u64 > limit;
        buf.truncate(limit as usize);
        self.left -= buf.len() as u64;
        Some((String::from_utf8_lossy(&buf).into_owned(), cut))
    }
}

fn workbook(bytes: &[u8], out: &mut Out) -> Option<()> {
    let zip = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    let mut book = Book {
        zip,
        left: BOOK_MAX,
    };
    let (main, _) = book.part("xl/workbook.xml")?;
    let mut targets: HashMap<String, String> = HashMap::new();
    if let Some((rels, _)) = book.part("xl/_rels/workbook.xml.rels") {
        for t in tags(&rels).filter(|t| t.name == "Relationship" && !t.close) {
            if let (Some(id), Some(to)) = (t.attr("Id"), t.attr("Target")) {
                targets.insert(id, to);
            }
        }
    }
    let mut epoch_1904 = false;
    let mut sheets: Vec<(String, String, bool)> = Vec::new();
    for t in tags(&main).filter(|t| !t.close) {
        match t.name {
            "workbookPr" => {
                epoch_1904 = matches!(t.attr("date1904").as_deref(), Some("1" | "true"))
            }
            "sheet" => {
                let n = sheets.len() + 1;
                let to = t.prefixed("id").and_then(|id| targets.get(&id).cloned());
                let to = to.unwrap_or_else(|| format!("worksheets/sheet{n}.xml"));
                let path = match to.strip_prefix('/') {
                    Some(whole) => whole.to_string(),
                    None => format!("xl/{to}"),
                };
                let name = cell_text(&t.attr("name").unwrap_or_default());
                let name = if name.is_empty() {
                    format!("Sheet {n}")
                } else {
                    name
                };
                let hidden = t.attr("state").is_some_and(|s| s != "visible");
                sheets.push((name, path, hidden));
            }
            _ => {}
        }
    }
    let (strings, strings_cut) = match book.part("xl/sharedStrings.xml") {
        Some((xml, cut)) => (shared_strings(&xml), cut),
        None => (Vec::new(), false),
    };
    let formats = book
        .part("xl/styles.xml")
        .map(|(xml, _)| cell_formats(&xml))
        .unwrap_or_default();
    let cells = Cells {
        strings: &strings,
        formats: &formats,
        epoch_1904,
    };
    let more = sheets.len().saturating_sub(SHEETS_MAX);
    for (name, path, hidden) in sheets.into_iter().take(SHEETS_MAX) {
        if out.full() {
            break;
        }
        // A chart sheet, or a part that is not there, has no rows.
        let Some((xml, cut)) = book.part(&path) else {
            continue;
        };
        let place = if hidden {
            format!("{name} (hidden sheet)")
        } else {
            name
        };
        sheet(&xml, &place, &cells, cut, out);
    }
    if more > 0 {
        out.line(&format!(
            "[Only the first {SHEETS_MAX} sheets were read; {more} more were not]"
        ));
    }
    if strings_cut {
        out.line("[This workbook is too large to read whole: some cells are missing]");
    }
    Some(())
}

/// What a cell's own record points at.
struct Cells<'a> {
    strings: &'a [String],
    formats: &'a [Format],
    epoch_1904: bool,
}

/// One sheet's rows, from its XML.
fn sheet(xml: &str, place: &str, cells: &Cells, mut cut: bool, out: &mut Out) {
    let mut row: Vec<String> = Vec::new();
    let (mut n, mut kept, mut wide) = (0usize, 0usize, false);
    // The cell being read: its column, its type, its style, its value.
    let (mut col, mut kind, mut style) = (0usize, String::new(), 0usize);
    let (mut value, mut formula, mut in_cell) = (String::new(), false, false);
    for t in tags(xml) {
        match (t.name, t.close) {
            ("row", false) => {
                n = t
                    .attr("r")
                    .and_then(|r| r.parse().ok())
                    .unwrap_or(n.saturating_add(1));
                row.clear();
                col = 0;
            }
            ("row", true) => {
                if let Some(held) = trimmed(&mut row) {
                    if kept == ROWS_MAX {
                        cut = true;
                        break;
                    }
                    kept += 1;
                    out.row(&format!("{place}, row {n}"), held);
                    if out.full() {
                        return; // the caller cuts the text here, and says so
                    }
                }
                row.clear();
            }
            ("c", false) => {
                col = t
                    .attr("r")
                    .and_then(|r| column(&r))
                    .unwrap_or(col.saturating_add(1));
                kind = t.attr("t").unwrap_or_default();
                style = t.attr("s").and_then(|s| s.parse().ok()).unwrap_or(0);
                value.clear();
                formula = false;
                in_cell = !t.empty;
            }
            ("f", false) if in_cell => formula = true,
            ("v" | "t", false) if in_cell && !t.empty => value.push_str(&t.text_after()),
            ("c", true) => {
                in_cell = false;
                let shown = cells.shown(&kind, style, &value, formula);
                if shown.is_empty() {
                    continue;
                }
                if col > COLS_MAX {
                    wide = true;
                    continue;
                }
                while row.len() + 1 < col {
                    row.push(String::new());
                }
                row.push(shown);
            }
            _ => {}
        }
    }
    if cut {
        out.line(&format!(
            "[{place} is too large to read whole: only its first {kept} rows were read]"
        ));
    }
    if wide {
        out.line(&format!(
            "[Only the first {COLS_MAX} columns of {place} were read]"
        ));
    }
}

impl Cells<'_> {
    /// A cell as a person sees it, near enough: words as they are, a date as a
    /// date, a percentage as one.
    fn shown(&self, kind: &str, style: usize, value: &str, formula: bool) -> String {
        let v = value.trim();
        match kind {
            "s" => v
                .parse::<usize>()
                .ok()
                .and_then(|i| self.strings.get(i))
                .map(|s| cell_text(s))
                .unwrap_or_default(),
            "b" if v == "1" => "TRUE".into(),
            "b" if v == "0" => "FALSE".into(),
            _ if v.is_empty() && formula && kind != "str" => {
                "(formula with no saved result)".into()
            }
            "str" | "inlineStr" | "e" | "d" => cell_text(value),
            _ => match v.parse::<f64>() {
                Ok(x) if x.is_finite() => self
                    .formats
                    .get(style)
                    .copied()
                    .unwrap_or_default()
                    .shown(x, self.epoch_1904),
                _ => cell_text(value),
            },
        }
    }
}

/// `C4` is column 3. None when it names none.
fn column(r: &str) -> Option<usize> {
    let mut n = 0usize;
    for c in r.bytes().take_while(u8::is_ascii_alphabetic).take(4) {
        n = n * 26 + (c.to_ascii_uppercase() - b'A') as usize + 1;
    }
    (n > 0).then_some(n)
}

fn shared_strings(xml: &str) -> Vec<String> {
    let (mut out, mut one, mut reading_aid) = (Vec::new(), String::new(), false);
    for t in tags(xml) {
        match (t.name, t.close) {
            ("si", false) if t.empty => out.push(String::new()),
            ("si", false) => one.clear(),
            ("si", true) => out.push(std::mem::take(&mut one)),
            ("rPh", close) => reading_aid = !close && !t.empty, // how a word is said, not the word
            ("t", false) if !t.empty && !reading_aid => one.push_str(&t.text_after()),
            _ => {}
        }
    }
    out
}

/// How a cell shows its number, as far as it changes what the number says.
#[derive(Clone, Copy, Default, PartialEq, Debug)]
enum Format {
    #[default]
    Plain,
    Percent,
    Date,
    DateTime,
    Time,
}

/// Each cell style's format, in the order the cells name them.
fn cell_formats(xml: &str) -> Vec<Format> {
    let mut codes: HashMap<u32, Format> = HashMap::new();
    let (mut out, mut in_cells) = (Vec::new(), false);
    for t in tags(xml) {
        match (t.name, t.close) {
            ("numFmt", false) => {
                if let (Some(id), Some(code)) = (
                    t.attr("numFmtId").and_then(|i| i.parse().ok()),
                    t.attr("formatCode"),
                ) {
                    codes.insert(id, Format::of(&code));
                }
            }
            ("cellXfs", close) => in_cells = !close && !t.empty,
            ("xf", false) if in_cells => {
                let id = t.attr("numFmtId").and_then(|i| i.parse().ok()).unwrap_or(0);
                out.push(codes.get(&id).copied().unwrap_or(match id {
                    9 | 10 => Format::Percent,
                    14..=17 => Format::Date,
                    22 => Format::DateTime,
                    18..=21 | 45..=47 => Format::Time,
                    _ => Format::Plain,
                }));
            }
            _ => {}
        }
    }
    out
}

impl Format {
    /// What a format code (`dd/mm/yyyy`, `0.0%`) makes of a number.
    fn of(code: &str) -> Self {
        // Quoted words, escaped characters and [bracketed] colours and
        // currencies are not part of the pattern; [h] is hours past a day.
        let elapsed = ["[h", "[m", "[s"]
            .iter()
            .any(|e| code.to_ascii_lowercase().contains(e));
        let (mut plain, mut chars) = (String::new(), code.chars());
        while let Some(c) = chars.next() {
            match c {
                '"' => chars.by_ref().take_while(|c| *c != '"').for_each(drop),
                '[' => chars.by_ref().take_while(|c| *c != ']').for_each(drop),
                '\\' | '_' | '*' => drop(chars.next()),
                c => plain.push(c.to_ascii_lowercase()),
            }
        }
        let has = |cs: &[char]| plain.contains(cs);
        let time = elapsed && !has(&['y', 'd']) || has(&['h', 's']) && plain != "general";
        let day = !elapsed && (has(&['y', 'd']) || has(&['m']) && !time);
        match (day, time) {
            (true, true) => Self::DateTime,
            (true, false) => Self::Date,
            (false, true) => Self::Time,
            _ if has(&['%']) => Self::Percent,
            _ => Self::Plain,
        }
    }

    fn shown(self, x: f64, epoch_1904: bool) -> String {
        match self {
            Self::Plain => number(x),
            Self::Percent => format!("{}%", number(x * 100.0)),
            Self::Time if (0.0..1.0e6).contains(&x) => {
                let mins = (x * 1440.0).round() as u64;
                format!("{:02}:{:02}", mins / 60, mins % 60)
            }
            Self::Date | Self::DateTime => {
                date(x, epoch_1904, self == Self::DateTime).unwrap_or_else(|| number(x))
            }
            Self::Time => number(x),
        }
    }
}

/// A date from the day number a workbook keeps it as.
fn date(x: f64, epoch_1904: bool, with_time: bool) -> Option<String> {
    let x = if epoch_1904 { x + 1462.0 } else { x };
    if !(1.0..2_958_466.0).contains(&x) {
        return None;
    }
    // Excel counts a 29 February 1900 that never was: days before it are one on.
    let base = chrono::NaiveDate::from_ymd_opt(1899, 12, if x < 60.0 { 31 } else { 30 })?;
    let mins = (x * 1440.0).round() as i64;
    let at = base.and_hms_opt(0, 0, 0)? + chrono::Duration::minutes(mins);
    Some(
        at.format(if with_time {
            "%Y-%m-%d %H:%M"
        } else {
            "%Y-%m-%d"
        })
        .to_string(),
    )
}

/// A number to the 15 figures a workbook holds, so 0.1 + 0.2 reads 0.3.
fn number(x: f64) -> String {
    let y: f64 = format!("{x:.14e}").parse().unwrap_or(x);
    if y == 0.0 {
        return "0".into();
    }
    format!("{y}")
}

// ── the few tags a sheet is made of ──────────────────────────────────────────

/// One tag: its name without a prefix, its attributes as written, and the text
/// up to the next tag.
struct Tag<'a> {
    name: &'a str,
    close: bool,
    /// `<c/>`: it holds nothing and no closing tag follows.
    empty: bool,
    attrs: &'a str,
    after: &'a str,
}

impl Tag<'_> {
    fn attrs(&self) -> impl Iterator<Item = (&str, &str)> {
        let mut rest = self.attrs;
        std::iter::from_fn(move || {
            let (name, tail) = rest.split_once('=')?;
            let tail = tail.trim_start();
            let quote = tail.chars().next().filter(|c| matches!(c, '"' | '\''))?;
            let (value, more) = tail[1..].split_once(quote)?;
            rest = more;
            Some((name.trim(), value))
        })
    }
    fn attr(&self, name: &str) -> Option<String> {
        self.attrs()
            .find(|(n, _)| *n == name)
            .map(|(_, v)| super::office::unescape(v))
    }
    /// An attribute by its name after a prefix, whatever the prefix (`r:id`).
    fn prefixed(&self, name: &str) -> Option<String> {
        self.attrs()
            .find(|(n, _)| n.split_once(':').is_some_and(|(_, n)| n == name))
            .map(|(_, v)| super::office::unescape(v))
    }
    fn text_after(&self) -> String {
        super::office::unescape(self.after)
    }
}

fn tags(xml: &str) -> impl Iterator<Item = Tag<'_>> {
    let mut rest = xml;
    std::iter::from_fn(move || loop {
        let at = rest.find('<')?;
        rest = &rest[at + 1..];
        if let Some(comment) = rest.strip_prefix("!--") {
            rest = comment.split_once("-->").map_or("", |(_, more)| more);
            continue;
        }
        // The tag's end: a `>` in an attribute's value is not it.
        let mut quote = None;
        let end = rest.bytes().position(|b| match (quote, b) {
            (Some(q), _) => {
                if b == q {
                    quote = None;
                }
                false
            }
            (None, b'"' | b'\'') => {
                quote = Some(b);
                false
            }
            (None, _) => b == b'>',
        })?;
        let inside = &rest[..end];
        rest = &rest[end + 1..];
        if inside.starts_with(['!', '?']) {
            continue;
        }
        let close = inside.starts_with('/');
        let inside = inside.trim_start_matches('/');
        let empty = inside.ends_with('/');
        let inside = inside.trim_end_matches('/');
        let (name, attrs) = inside
            .split_once(|c: char| c.is_whitespace())
            .unwrap_or((inside, ""));
        let after = rest.find('<').map_or(rest, |i| &rest[..i]);
        return Some(Tag {
            name: name.rsplit(':').next().unwrap_or(name),
            close,
            empty,
            attrs,
            after,
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn archive(files: &[(&str, &str)]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut buf);
            let opt = zip::write::SimpleFileOptions::default();
            for (name, body) in files {
                z.start_file(*name, opt).unwrap();
                z.write_all(body.as_bytes()).unwrap();
            }
            z.finish().unwrap();
        }
        buf.into_inner()
    }

    const BOOK: &str = r#"<workbook xmlns:r="x"><sheets><sheet name="Pricing &amp; rates" sheetId="7" r:id="rId3"/><sheet name="Notes" sheetId="2" state="hidden" r:id="rId1"/></sheets></workbook>"#;
    const RELS: &str = r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Target="/xl/worksheets/sheet9.xml"/></Relationships>"#;
    const STRINGS: &str = r#"<sst><si><t>Item</t></si><si><r><t>Mar</t></r><r><t xml:space="preserve">quee
 (large)</t></r><rPh><t>x</t></rPh></si></sst>"#;
    const STYLES: &str = r#"<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="[$£-809]#,##0.00"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="9"/><xf numFmtId="165"/></cellXfs></styleSheet>"#;

    fn book(sheet: &str) -> Vec<u8> {
        archive(&[
            ("xl/workbook.xml", BOOK),
            ("xl/_rels/workbook.xml.rels", RELS),
            ("xl/sharedStrings.xml", STRINGS),
            ("xl/styles.xml", STYLES),
            ("xl/worksheets/sheet9.xml", sheet),
            (
                "xl/worksheets/sheet1.xml",
                r#"<x:worksheet><x:row><x:c t="inlineStr"><x:is><x:t>Check</x:t></x:is></x:c></x:row></x:worksheet>"#,
            ),
        ])
    }

    #[test]
    fn a_workbook_reads_row_by_row_with_its_sheet_and_row() {
        let b = book(concat!(
            r#"<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="str"><v>Rate</v></c></row>"#,
            r#"<row r="2"><c r="A2" s="1"/></row>"#,
            r#"<row r="4"><c r="A4" t="s"><v>1</v></c><c r="B4"><v>2</v></c><c r="C4" s="3"><f>SUM(D1:D9)</f><v>1200.5000000000002</v></c><c r="D4" s="1"><v>46371</v></c><c r="E4" s="2"><v>0.2</v></c></row>"#,
            r#"<row r="5"><c r="A5"><f>HYPERLINK("http://x")</f></c><c r="B5" t="b"><v>1</v></c><c r="C5" t="e"><v>#REF!</v></c></row></sheetData></worksheet>"#,
        ));
        assert_eq!(
            text("xlsx", &b, 10_000).unwrap(),
            "Pricing & rates, row 1: Item |  | Rate\n\
             Pricing & rates, row 4: Marquee (large) | 2 | 1200.5 | 2026-12-15 | 20%\n\
             Pricing & rates, row 5: (formula with no saved result) | TRUE | #REF!\n\
             Notes (hidden sheet), row 1: Check\n"
        );
    }

    #[test]
    fn an_upload_is_capped_and_says_what_was_left_out() {
        let cell = "<c><v>1</v></c>";
        let rows = format!("<row>{cell}</row>").repeat(ROWS_MAX + 3);
        let t = text("xlsx", &book(&rows), usize::MAX).unwrap();
        assert!(t.contains(&format!("row {ROWS_MAX}: 1\n[Pricing & rates is too large")));
        assert!(!t.contains(&format!("row {}: 1", ROWS_MAX + 1)));
        let wide = format!("<row>{}</row>", cell.repeat(COLS_MAX + 1));
        let t = text("xlsx", &book(&wide), usize::MAX).unwrap();
        assert!(t.contains("[Only the first 100 columns of Pricing & rates were read]"));
        // The text the caller asked for bounds the work, not only the reply.
        let t = text("xlsx", &book(&rows), 200).unwrap();
        assert!(t.len() < 400, "{}", t.len());
        // A column far out allocates nothing.
        let far = r#"<row><c r="ZZZZ1"><v>1</v></c><c r="A1"><v>1</v></c></row>"#;
        assert!(text("xlsx", &book(far), 1000)
            .unwrap()
            .contains("row 1: 1\n"));
        let long = text("csv", "x".repeat(CELL_MAX + 50).as_bytes(), usize::MAX).unwrap();
        assert_eq!(long.chars().filter(|c| *c == 'x').count(), CELL_MAX);
    }

    #[test]
    fn a_part_that_unpacks_huge_is_cut_not_unpacked() {
        // Kilobytes packed, more than PART_MAX unpacked.
        let bomb = format!(
            "<row><c><v>7</v></c></row>{}",
            " ".repeat(PART_MAX as usize + 10)
        );
        let b = book(&bomb);
        assert!(b.len() < 200_000);
        let t = text("xlsx", &b, 10_000).unwrap();
        assert!(t.starts_with("Pricing & rates, row 1: 7\n[Pricing & rates is too large"));
    }

    #[test]
    fn an_entity_or_a_broken_file_is_not_followed() {
        let evil = concat!(
            r#"<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]>"#,
            r#"<row><c t="str"><v>&a;</v></c></row>"#
        );
        assert!(text("xlsx", &book(evil), 1000)
            .unwrap()
            .contains("row 1: &a;"));
        assert!(text("xlsx", b"\xd0\xcf\x11\xe0 locked", 1000).is_none());
        assert!(text("xlsx", &archive(&[("word/document.xml", "<x/>")]), 1000).is_none());
        for broken in [
            "<",
            "<row",
            "<row><c",
            "<row r='",
            "<c></c></row>",
            "<row r=\"1\"><c><v>",
        ] {
            text("xlsx", &book(broken), 1000);
        }
    }

    #[test]
    fn a_csv_reads_as_rows() {
        let t = |b: &[u8]| text("csv", b, 10_000);
        assert_eq!(
            t(b"Item,Qty,Rate\r\n\r\n\"Stage, large\",2,\"say \"\"when\"\"\nplease\"\r\n").unwrap(),
            "Row 1: Item | Qty | Rate\nRow 3: Stage, large | 2 | say \"when\" please\n"
        );
        assert_eq!(
            t(b"a;b\n1,5;2\n").unwrap(),
            "Row 1: a | b\nRow 2: 1,5 | 2\n"
        );
        // As Excel saves one on Windows: a pound sign is one byte.
        assert_eq!(t(b"Fee,\xa31,200\n").unwrap(), "Row 1: Fee | £1 | 200\n");
        assert_eq!(t(b"\xef\xbb\xbfFee,1").unwrap(), "Row 1: Fee | 1\n");
        assert_eq!(t(b"\xff\xfeF\0,\01\0").unwrap(), "Row 1: F | 1\n");
        assert_eq!(text("tsv", b"a,b\tc", 99).unwrap(), "Row 1: a,b | c\n");
        assert!(t(b" ,,\n\n").is_none());
    }

    #[test]
    fn a_format_code_says_when_a_number_is_a_date() {
        for (code, is) in [
            ("General", Format::Plain),
            ("#,##0.00 \"days\"", Format::Plain),
            ("[Red]0", Format::Plain),
            ("0.0%", Format::Percent),
            ("d mmm yy", Format::Date),
            ("mmm-yy", Format::Date),
            ("yyyy-mm-dd hh:mm", Format::DateTime),
            ("[h]:mm", Format::Time),
            ("h:mm AM/PM", Format::Time),
        ] {
            assert_eq!(Format::of(code), is, "{code}");
        }
        assert_eq!(Format::Time.shown(1.5, false), "36:00");
        assert_eq!(Format::DateTime.shown(46371.75, false), "2026-12-15 18:00");
        assert_eq!(Format::Date.shown(1.0, false), "1900-01-01");
        assert_eq!(Format::Date.shown(-4.0, false), "-4");
    }
}
