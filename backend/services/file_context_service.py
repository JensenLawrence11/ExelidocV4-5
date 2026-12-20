"""Extract bounded text context from user-selected files."""
import csv
import io
import json
import os
import re
import zipfile
from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from pypdf import PdfReader
from pypdf.errors import PdfReadError


MAX_FILES = 3
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_TOTAL_FILE_BYTES = 6 * 1024 * 1024
MAX_FILE_CONTEXT_CHARS = 20_000
ALLOWED_EXTENSIONS = {".csv", ".tsv", ".txt", ".md", ".json", ".xlsx", ".docx", ".pdf"}


def _safe_filename(filename):
    name = os.path.basename((filename or "").replace("\\", "/"))
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()
    if not name or len(name) > 160:
        raise ValueError("Selected files must have a valid filename of 160 characters or fewer.")
    return name


def _read_file(file_storage, total_bytes):
    filename = _safe_filename(file_storage.filename)
    extension = os.path.splitext(filename)[1].lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise ValueError(f"{filename} uses an unsupported file type.")

    content = file_storage.stream.read(MAX_FILE_BYTES + 1)
    if not content:
        raise ValueError(f"{filename} is empty.")
    if len(content) > MAX_FILE_BYTES:
        raise ValueError(f"{filename} exceeds the 4 MB per-file limit.")
    total_bytes += len(content)
    if total_bytes > MAX_TOTAL_FILE_BYTES:
        raise ValueError("Selected files exceed the 6 MB total limit.")
    return filename, extension, content, total_bytes


def _validate_archive(content):
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            entries = archive.infolist()
            if (
                len(entries) > 2000
                or sum(entry.file_size for entry in entries) > 32 * 1024 * 1024
                or any(entry.file_size > 16 * 1024 * 1024 for entry in entries)
            ):
                raise ValueError("A selected Office file expands beyond the supported size.")
    except zipfile.BadZipFile as error:
        raise ValueError("A selected Office file is invalid or damaged.") from error


def _extract_docx(content):
    _validate_archive(content)
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            document = archive.read("word/document.xml")
        if len(document) > 16 * 1024 * 1024:
            raise ValueError("The Word document is too large to read.")
        root = ElementTree.fromstring(document)
    except (
        DefusedXmlException,
        KeyError,
        zipfile.BadZipFile,
        ElementTree.ParseError,
    ) as error:
        raise ValueError("The selected Word document is invalid or damaged.") from error

    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    paragraphs = []
    for paragraph in root.iter(f"{namespace}p"):
        text = "".join(node.text or "" for node in paragraph.iter(f"{namespace}t"))
        if text.strip():
            paragraphs.append(text)
    return "\n".join(paragraphs)


def _extract_xlsx(content):
    _validate_archive(content)
    try:
        workbook = load_workbook(
            io.BytesIO(content),
            read_only=True,
            data_only=False,
            keep_links=False,
        )
    except (InvalidFileException, KeyError, OSError, ValueError, zipfile.BadZipFile) as error:
        raise ValueError("The selected Excel workbook is invalid or damaged.") from error

    lines = []
    try:
        for worksheet in workbook.worksheets[:10]:
            lines.append(f"[Sheet: {worksheet.title}]")
            row_count = min(worksheet.max_row or 0, 150)
            column_count = min(worksheet.max_column or 0, 40)
            if row_count and column_count:
                for row in worksheet.iter_rows(
                    min_row=1,
                    max_row=row_count,
                    min_col=1,
                    max_col=column_count,
                    values_only=True,
                ):
                    if not any(value is not None for value in row):
                        continue
                    lines.append("\t".join("" if value is None else str(value) for value in row))
                    if sum(map(len, lines)) >= MAX_FILE_CONTEXT_CHARS:
                        break
            if sum(map(len, lines)) >= MAX_FILE_CONTEXT_CHARS:
                break
    finally:
        workbook.close()
    return "\n".join(lines)


def _extract_pdf(content):
    try:
        reader = PdfReader(io.BytesIO(content), strict=True)
        if reader.is_encrypted:
            raise ValueError("Password-protected PDF files are not supported.")
        if len(reader.pages) > 50:
            raise ValueError("PDF files must have 50 pages or fewer.")
        text = []
        for page in reader.pages:
            page_text = page.extract_text() or ""
            if page_text:
                text.append(page_text)
            if sum(map(len, text)) >= MAX_FILE_CONTEXT_CHARS:
                break
    except PdfReadError as error:
        raise ValueError("The selected PDF is invalid or damaged.") from error
    return "\n".join(text)

def _decode_text(content):
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return content.decode("utf-16")
        except UnicodeDecodeError as error:
            raise ValueError("The selected text file could not be decoded.") from error
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    return content.decode("latin-1")  # never fails

def _extract_text(extension, content):
    text = _decode_text(content)

    if extension == ".json":
        try:
            parsed = json.loads(text)
        except (json.JSONDecodeError, RecursionError) as error:
            raise ValueError("The selected JSON file is invalid.") from error
        return json.dumps(parsed, ensure_ascii=False, indent=2)
    if extension in {".csv", ".tsv"}:
        if extension == ".tsv":
            delimiter = "\t"
        else:
            try:
                delimiter = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|").delimiter
            except csv.Error:
                delimiter = ","
        rows = []
        output_chars = 0
        try:
            for row_number, row in enumerate(csv.reader(io.StringIO(text), delimiter=delimiter)):
                if row_number >= 2000:
                    break
                line = "\t".join(row)
                if output_chars + len(line) + 1 > MAX_FILE_CONTEXT_CHARS:
                    break
                rows.append(line)
                output_chars += len(line) + 1
        except csv.Error as error:
            raise ValueError("The selected delimited-text file is invalid.") from error
        return "\n".join(rows)
    return text

def _extract_file_text(extension, content):
    if extension == ".docx":
        return _extract_docx(content)
    if extension == ".xlsx":
        return _extract_xlsx(content)
    if extension == ".pdf":
        return _extract_pdf(content)
    return _extract_text(extension, content)


def extract_context_files(files):
    if not isinstance(files, list) or not 1 <= len(files) <= MAX_FILES:
        raise ValueError("Select between 1 and 3 supported files.")

    sections = []
    total_bytes = 0
    for file_storage in files:
        filename, extension, content, total_bytes = _read_file(file_storage, total_bytes)
        text = _extract_file_text(extension, content)
        text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text).strip()
        if not text:
            raise ValueError(f"{filename} contains no extractable text.")
        remaining = MAX_FILE_CONTEXT_CHARS - sum(map(len, sections))
        if remaining <= 0:
            break
        sections.append(f"File: {filename}\n{text[:remaining]}")

    if not sections:
        raise ValueError("The selected files contain no extractable text.")
    return "\n\n".join(sections)
