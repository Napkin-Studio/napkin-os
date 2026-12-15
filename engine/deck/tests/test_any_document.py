"""Package 61: any document a person attaches reaches the deck as a source. The host sends a PDF, Word, PowerPoint, Excel, email or picture's
own bytes with build_deck; the server writes each as the file it is, opens it first (no model call), passes the readable ones as --doc and
reports each in run.documents: read, or 'could not read' with the reason (password-protected, damaged, an old format), never a silent drop
and never a fake read. Every fixture is made here, invented (Zestcrate is FICTIONAL); no client material.
"""
from __future__ import annotations

import base64
import io
import zipfile
from pathlib import Path

import pytest

from deck import inputs
from deck import server as srv

FERN = Path(__file__).parent / "fixtures" / "fernley"
INPUTS = {"prompt": {"text": "Pitch for Zestcrate (FICTIONAL)", "client": "Zestcrate", "project": "Spring 2027", "agency": ""},
          "kind": "agency", "format": "pitch"}
LINES = ["Zestcrate (FICTIONAL) rate card", "Zestcrate delivers 14,000 citrus boxes a month across nine stores.",
         "Repeat orders grew 12% in 2026; the goal is 20% in 2027.", "Budget for the spring campaign: 80k, media included.",
         "Mandatory: the crate logo on every frame, and no price claims without a source."]


def pdf_bytes(lines=LINES) -> bytes:
    """A small, valid one-page PDF with real text (over 200 characters, so the reader keeps its text layer and never transcribes it)."""
    def esc(t):
        return t.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = "BT /F1 11 Tf 40 780 Td 14 TL " + " ".join(f"({esc(t)}) Tj T*" for t in lines) + " ET"
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offs = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode("latin-1")
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{o:010d} 00000 n \n".encode() for o in offs)
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def locked_pdf_bytes() -> bytes:
    pypdf = pytest.importorskip("pypdf")
    w = pypdf.PdfWriter(clone_from=pypdf.PdfReader(io.BytesIO(pdf_bytes())))
    w.encrypt("secret")
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def docx_bytes() -> bytes:
    import docx
    d = docx.Document()
    for t in LINES:
        d.add_paragraph(t)
    t = d.add_table(rows=1, cols=2)
    t.rows[0].cells[0].text, t.rows[0].cells[1].text = "Stores", "9"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def pptx_bytes() -> bytes:
    from pptx import Presentation
    from pptx.util import Inches
    prs = Presentation()
    s1 = prs.slides.add_slide(prs.slide_layouts[1])
    s1.shapes.title.text = "Zestcrate (FICTIONAL) spring plan"
    s1.placeholders[1].text = "Repeat orders: grow 20% in 2027"
    s1.notes_slide.notes_text_frame.text = "Say the 14,000 boxes figure"
    s2 = prs.slides.add_slide(prs.slide_layouts[5])
    s2.shapes.title.text = "Stores"
    tbl = s2.shapes.add_table(2, 2, Inches(1), Inches(2), Inches(4), Inches(1)).table
    for (r, c), v in {(0, 0): "City", (0, 1): "Stores", (1, 0): "Dublin", (1, 1): "9"}.items():
        tbl.cell(r, c).text = v
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def xlsx_bytes() -> bytes:
    """A minimal .xlsx written by hand (no spreadsheet library): one sheet, shared strings and a number."""
    m = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    files = {
        "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
        "xl/workbook.xml": f'<?xml version="1.0"?><workbook xmlns="{m}" xmlns:r="{r}"><sheets><sheet name="Rates" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                                      '<Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/sharedStrings.xml": f'<?xml version="1.0"?><sst xmlns="{m}"><si><t>Channel</t></si><si><t>Budget</t></si><si><t>Zestcrate radio</t></si></sst>',
        "xl/worksheets/sheet1.xml": f'<?xml version="1.0"?><worksheet xmlns="{m}"><sheetData>'
                                    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
                                    '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>80000</v></c></row></sheetData></worksheet>',
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for k, v in files.items():
            z.writestr(k, v)
    return buf.getvalue()


PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
OLE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 600


def b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


def write(tmp_path: Path, name: str, data: bytes) -> Path:
    p = tmp_path / name
    p.write_bytes(data)
    return p


# ── reading: each format the deck now takes ───────────────────────────────────────────────────────────────────────────────────────────

def test_a_powerpoint_is_read_slide_by_slide_with_its_tables_and_notes(tmp_path):
    got = inputs.load_doc(write(tmp_path, "plan.pptx", pptx_bytes()))
    assert got["pages"] == 2
    assert got["text"].startswith("[p1]\nZestcrate (FICTIONAL) spring plan\nRepeat orders: grow 20% in 2027\nNotes: Say the 14,000 boxes figure")
    assert "[p2]\nStores\nCity | Stores\nDublin | 9" in got["text"]


def test_an_excel_workbook_is_read_sheet_by_sheet_without_a_spreadsheet_library(tmp_path):
    got = inputs.load_doc(write(tmp_path, "rates.xlsx", xlsx_bytes()))
    assert got["pages"] == 1 and "note" not in got
    assert got["text"] == "[p1]\nSheet: Rates\nChannel\tBudget\nZestcrate radio\t80000"


def test_check_doc_passes_every_readable_format(tmp_path):
    files = {"rate-card.pdf": pdf_bytes(), "brief.docx": docx_bytes(), "plan.pptx": pptx_bytes(), "rates.xlsx": xlsx_bytes(),
             "logo.png": PNG, "notes.csv": b"store,boxes\nDublin,900\n", "mail.eml": b"Subject: Zestcrate\n\nBudget 80k.\n"}
    for name, data in files.items():
        assert inputs.check_doc(write(tmp_path, name, data)) is None, name


@pytest.mark.parametrize("name,data,why", [
    ("locked.docx", OLE, "password-protected or saved in an old Word format"),
    ("broken.pptx", b"not a zip at all, just words", "it is not a PowerPoint file"),
    ("old.doc", b"\xd0\xcf\x11\xe0 old binary", "Word 97-2003 (.doc) files cannot be read: save it as .docx or PDF"),
    ("old.ppt", b"\xd0\xcf\x11\xe0 old binary", "PowerPoint 97-2003 (.ppt) files cannot be read"),
    ("renamed.pdf", b"PK\x03\x04 a zip renamed to .pdf", "it is not a PDF"),
    ("empty.txt", b"", "the file is empty"),
    ("blob.bin", b"\x00\x01\x02\x03binary", "this kind of file (.bin) cannot be read"),
    ("fake.png", b"GIF89a not a png", "it is not a picture this deck can read"),
])
def test_check_doc_says_why_a_file_cannot_be_read(tmp_path, name, data, why):
    assert why in (inputs.check_doc(write(tmp_path, name, data)) or "")


def test_a_password_protected_pdf_is_named_as_such(tmp_path):
    assert inputs.check_doc(write(tmp_path, "locked.pdf", locked_pdf_bytes())) == "it is password-protected: save a copy without the password"


def test_a_word_file_with_no_words_is_not_counted_as_read(tmp_path):
    import docx
    buf = io.BytesIO()
    docx.Document().save(buf)
    assert inputs.check_doc(write(tmp_path, "blank.docx", buf.getvalue())) == "no words were found in this Word file"


# ── the server: bytes in, real files out, an honest report ────────────────────────────────────────────────────────────────────────────

def test_documents_accepts_bytes_and_skipped_files_and_refuses_bad_ones():
    ok = [{"name": "rate-card.pdf", "data": b64(pdf_bytes())}, {"name": "huge.pdf", "skipped": "it is over 10 MB"},
          {"name": "board.pptx", "text": "Slide one", "why": "it is over 10 MB, so only its words are read"}]
    assert srv.documents({"documents": ok}) == ok
    for bad in ([{"name": "a.pdf", "data": "not base64!"}], [{"name": "a.pdf", "data": "eA==", "text": "both"}],
                [{"name": "a.pdf", "skipped": " "}], [{"name": "a.pdf", "data": "x" * (srv.DOC_DATA_MAX + 4)}]):
        with pytest.raises(srv.Refused) as e:
            srv.documents({"documents": bad})
        assert e.value.status == 400 and "documents" in e.value.message


def test_doc_args_writes_each_file_as_it_is_and_reports_what_it_could_not_read(tmp_path):
    docs = [{"name": "rate-card.pdf", "data": b64(pdf_bytes())}, {"name": "brief.docx", "data": b64(docx_bytes())},
            {"name": "plan.pptx", "data": b64(pptx_bytes())}, {"name": "rates.xlsx", "data": b64(xlsx_bytes())},
            {"name": "locked.docx", "data": b64(OLE)}, {"name": "huge.pdf", "skipped": "it is over 10 MB: attach a smaller copy"},
            {"name": "notes.txt", "text": "Kept words: 9 stores."}]
    report: list = []
    argv = srv.doc_args(tmp_path, docs, report)
    pairs = dict(argv[i + 1].split("=", 1) for i in range(0, len(argv), 2))
    assert list(pairs) == ["rate_card_pdf", "brief_docx", "plan_pptx", "rates_xlsx", "notes"]
    assert [Path(p).name for p in pairs.values()] == ["rate-card.pdf", "brief.docx", "plan.pptx", "rates.xlsx", "notes.txt"], "own bytes keep their suffix"
    assert Path(pairs["rate_card_pdf"]).read_bytes() == pdf_bytes()
    assert report == [{"name": "rate-card.pdf", "read": True}, {"name": "brief.docx", "read": True}, {"name": "plan.pptx", "read": True},
                      {"name": "rates.xlsx", "read": True},
                      {"name": "locked.docx", "read": False,
                       "why": "it is password-protected or saved in an old Word format: save a copy without the password as .docx"},
                      {"name": "huge.pdf", "read": False, "why": "it is over 10 MB: attach a smaller copy"},
                      {"name": "notes.txt", "read": True}]
    assert not list((tmp_path / "documents").glob("*/locked.docx")), "an unreadable file is not left for the run"
    # what run_deck makes of them: every readable file's words are a source, under its own name
    inp = inputs.load(None, docs=[(k, Path(p)) for k, p in pairs.items()], prompt_text="Pitch for Zestcrate")
    assert "14,000 citrus boxes" in inp.docs["rate_card_pdf"]["text"] and inp.docs["rate_card_pdf"]["pages"] == 1
    assert "Budget for the spring campaign: 80k" in inp.docs["brief_docx"]["text"] and "Stores | 9" in inp.docs["brief_docx"]["text"]
    assert "Repeat orders: grow 20% in 2027" in inp.docs["plan_pptx"]["text"]
    assert "Zestcrate radio\t80000" in inp.docs["rates_xlsx"]["text"]


def test_the_run_says_which_attached_files_the_deck_read(tmp_path, monkeypatch):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "runs" / "doc", "doc")
    d.folder = tmp_path / "runs" / "doc" / "k"
    d.folder.mkdir(parents=True)
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    docs = [{"name": "rate-card.pdf", "data": b64(pdf_bytes())}, {"name": "locked.pdf", "data": b64(locked_pdf_bytes())}]
    req = srv.validate_request({"doc": "doc", "inputs": INPUTS, "documents": docs, "mode": "replay", "render": True}, cfg)
    s.call_engine(d, req, None)
    assert seen[0].count("--doc") == 1, "the locked PDF is not passed to the run"
    d.req = req
    run = s.view(d)["run"]
    assert run["documents"] == [{"name": "rate-card.pdf", "read": True},
                                {"name": "locked.pdf", "read": False, "why": "it is password-protected: save a copy without the password"}]
    s.write_current(d)
    assert s.restore("doc").documents == run["documents"], "a restarted engine still says which files it read"


def test_a_pdf_sent_as_bytes_starts_a_fresh_run():
    base = {"inputs": INPUTS}
    a = srv.inputs_key(INPUTS, {**base, "documents": [{"name": "r.pdf", "data": b64(pdf_bytes())}]})
    assert a != srv.inputs_key(INPUTS, base)
    assert a != srv.inputs_key(INPUTS, {**base, "documents": [{"name": "r.pdf", "data": b64(pdf_bytes(LINES[:4] + ["Budget: 90k."]))}]})
