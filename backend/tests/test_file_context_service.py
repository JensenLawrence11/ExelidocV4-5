import io
import zipfile

import pytest
from openpyxl import Workbook
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from werkzeug.datastructures import FileStorage

from services.file_context_service import extract_context_files


def upload(name, content):
    return FileStorage(stream=io.BytesIO(content), filename=name)


def test_extracts_text_csv_and_json_context():
    context = extract_context_files([
        upload("notes.txt", b"Keep the summary concise."),
        upload("budget.csv", b"Category,Amount\nRent,1200\n"),
        upload("details.json", b'{"owner":"Alex","active":true}'),
    ])

    assert "File: notes.txt\nKeep the summary concise." in context
    assert "File: budget.csv\nCategory\tAmount\nRent\t1200" in context
    assert '"owner": "Alex"' in context


def test_extracts_docx_paragraph_text():
    document = b"""<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:p><w:r><w:t>Project overview</w:t></w:r></w:p>
      <w:p><w:r><w:t>Local file context</w:t></w:r></w:p></w:body>
    </w:document>"""
    contents = io.BytesIO()
    with zipfile.ZipFile(contents, "w") as archive:
        archive.writestr("word/document.xml", document)

    context = extract_context_files([upload("brief.docx", contents.getvalue())])

    assert "File: brief.docx\nProject overview\nLocal file context" in context


def test_rejects_docx_with_xml_entities():
    document = b"""<!DOCTYPE w:document [<!ENTITY sample "unsafe">]>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:p><w:r><w:t>&sample;</w:t></w:r></w:p></w:body>
    </w:document>"""
    contents = io.BytesIO()
    with zipfile.ZipFile(contents, "w") as archive:
        archive.writestr("word/document.xml", document)

    with pytest.raises(ValueError, match="invalid or damaged"):
        extract_context_files([upload("unsafe.docx", contents.getvalue())])


def test_extracts_excel_values_and_formulas():
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Forecast"
    sheet.append(["Month", "Revenue"])
    sheet.append(["January", 1200])
    sheet.append(["Total", "=SUM(B2:B2)"])
    contents = io.BytesIO()
    workbook.save(contents)

    context = extract_context_files([upload("forecast.xlsx", contents.getvalue())])

    assert "[Sheet: Forecast]" in context
    assert "Month\tRevenue" in context
    assert "Total\t=SUM(B2:B2)" in context


def test_extracts_text_from_pdf():
    workbook = PdfWriter()
    page = workbook.add_blank_page(width=200, height=200)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    font_ref = workbook._add_object(font)
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_ref}),
    })
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 20 100 Td (PDF source text) Tj ET")
    page[NameObject("/Contents")] = workbook._add_object(stream)
    contents = io.BytesIO()
    workbook.write(contents)

    context = extract_context_files([upload("source.pdf", contents.getvalue())])

    assert "File: source.pdf\nPDF source text" in context


@pytest.mark.parametrize(
    ("name", "content", "message"),
    [
        ("bad.exe", b"data", "unsupported file type"),
        ("empty.txt", b"", "is empty"),
        ("bad.json", b"{", "invalid"),
        ("bad.docx", b"not a zip archive", "invalid or damaged"),
        ("bad.pdf", b"not a PDF file", "invalid or damaged"),
    ],
)
def test_rejects_invalid_or_unsupported_files(name, content, message):
    with pytest.raises(ValueError, match=message):
        extract_context_files([upload(name, content)])


def test_rejects_too_many_files():
    files = [upload(f"{index}.txt", b"text") for index in range(4)]

    with pytest.raises(ValueError, match="between 1 and 3"):
        extract_context_files(files)
