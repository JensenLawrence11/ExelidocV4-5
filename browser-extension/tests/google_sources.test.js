const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const manifest = require("../manifest.json");
const { TextDecoder } = require("node:util");

const backgroundSource = fs.readFileSync(
  path.join(__dirname, "..", "background.js"),
  "utf8"
);

function createHarness({ currentSheetValues = [["Quarter", "Forecast"], ["Q1", 120]] } = {}) {
  let onMessage;
  const requests = [];
  const gmailBody = Buffer.from("Budget review email body").toString("base64url");
  const chrome = {
    runtime: {
      getManifest: () => ({ oauth2: { client_id: "test-client" } }),
      onMessage: {
        addListener(callback) {
          onMessage = callback;
        },
      },
      lastError: null,
    },
    storage: {
      local: {
        get: (_keys, callback) => {
          const value = { googleDataConnected: true, sessionToken: "test-session" };
          if (callback) callback(value);
          return Promise.resolve(value);
        },
      },
    },
    identity: {
      getAuthToken: (options, callback) => {
        const scopes = Array.from(options.scopes);
        assert.ok(
          JSON.stringify(scopes) === JSON.stringify([
            "https://www.googleapis.com/auth/gmail.readonly",
            "https://www.googleapis.com/auth/drive.readonly",
            "https://www.googleapis.com/auth/spreadsheets.readonly",
          ])
          || JSON.stringify(scopes) === JSON.stringify([
            "https://www.googleapis.com/auth/spreadsheets",
          ])
          || JSON.stringify(scopes) === JSON.stringify([
            "https://www.googleapis.com/auth/gmail.readonly",
          ])
        );
        callback("google-token");
      },
    },
  };
  const fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    const parsedUrl = new URL(url);
    const pathname = decodeURIComponent(parsedUrl.pathname);
    if (pathname.endsWith("/users/me/messages")) {
      return jsonResponse({ messages: [{ id: "message-1" }] });
    }
    if (pathname.endsWith("/users/me/messages/message-1")) {
      return jsonResponse({
        id: "message-1",
        labelIds: ["INBOX", "CATEGORY_PERSONAL"],
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "Subject", value: "Budget review" },
            { name: "From", value: "person@example.com" },
            { name: "Date", value: "Mon, 1 Jan 2026 12:00:00 +0000" },
          ],
          body: { data: gmailBody },
        },
      });
    }
    if (pathname.endsWith("/drive/v3/files")) {
      return jsonResponse({
        files: [
          {
            id: "doc-1",
            name: "Budget notes",
            mimeType: "application/vnd.google-apps.document",
            webViewLink: "https://docs.google.com/document/d/doc-1/edit",
          },
          {
            id: "sheet-1",
            name: "Forecast",
            mimeType: "application/vnd.google-apps.spreadsheet",
            webViewLink: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
          },
          {
            id: "slide-1",
            name: "Budget presentation",
            mimeType: "application/vnd.google-apps.presentation",
            webViewLink: "https://docs.google.com/presentation/d/slide-1/edit",
          },
        ],
      });
    }
    if (pathname.endsWith("/documents/doc-1")) {
      return jsonResponse({
        documentId: "doc-1",
        body: {
          content: [{
            paragraph: {
              elements: [{ textRun: { content: "Budget document details\n" } }],
            },
          }],
        },
      });
    }
    if (pathname.endsWith("/presentations/slide-1")) {
      return jsonResponse({
        title: "Budget presentation",
        slides: [{
          pageElements: [{
            shape: {
              text: {
                textElements: [{ textRun: { content: "Slide summary" } }],
              },
            },
          }],
        }],
      });
    }
    if (pathname.endsWith("/spreadsheets/sheet-1")) {
      return jsonResponse({
        properties: { title: "Forecast" },
        sheets: [{
          properties: {
            title: "Plan",
            sheetId: 123,
            gridProperties: { rowCount: 1000, columnCount: 26 },
          },
        }],
      });
    }
    if (pathname.endsWith("/spreadsheets/sheet-1/values/'Plan'!A1:Z100")) {
      return jsonResponse({ values: currentSheetValues });
    }
    if (pathname.endsWith("/spreadsheets/sheet-1/values/'Plan'!A1:B2")) {
      return jsonResponse({ values: currentSheetValues });
    }
    if (pathname.endsWith("/spreadsheets/sheet-1:batchUpdate")) {
      return jsonResponse({ spreadsheetId: "sheet-1" });
    }
    if (pathname.endsWith("/spreadsheets/new-book:batchUpdate")) {
      return jsonResponse({ spreadsheetId: "new-book" });
    }
    if (pathname === "/v4/spreadsheets" && options.method === "POST") {
      return jsonResponse({
        spreadsheetId: "new-book",
        sheets: [{
          properties: { sheetId: 401, title: "Budget" },
        }],
      });
    }
    if (url.endsWith("/api/ai/generate-text")) {
      return jsonResponse({ generated: "This presentation is about the budget." });
    }
    if (url.endsWith("/api/ai/extract-context-files")) {
      return jsonResponse({ context: "File: source.txt\nQuarterly plan details" });
    }
    if (url.endsWith("/api/ai/analyze-text")) {
      return jsonResponse({ corrected: "Draft based on the selected email." });
    }
    if (url.endsWith("/api/ai/edit-range")) {
      return jsonResponse({ correctedValues: [["Name", "New"]], notes: [] });
    }
    if (url.endsWith("/api/ai/format-range")) {
      return jsonResponse({
        formatting: { headerStyle: true, headerBackgroundColor: "#1A237E" },
        notes: ["Use a dark blue header."],
      });
    }
    if (url.endsWith("/api/ai/generate-spreadsheet")) {
      return jsonResponse({
        title: "Monthly Budget",
        sheets: [{
          title: "Budget",
          values: [
            ["Category", "Planned", "Actual", "Variance"],
            ["Housing", 1200, 1150, "=B2-C2"],
            ["Total", "=SUM(B2:B2)", "=SUM(C2:C2)", "=SUM(D2:D2)"],
          ],
          columnFormats: [{ columnIndex: 1, numberFormat: "CURRENCY" }],
        }],
        notes: ["Added formulas for totals and variance."],
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  vm.runInNewContext(backgroundSource, {
    chrome,
    fetch,
    URL,
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
    Blob,
    console: { info() {}, warn() {}, error() {} },
    encodeURIComponent,
    FormData,
    JSON,
    Promise,
    Error,
    String,
    Array,
    Number,
  });

  return {
    requests,
    send(message, sender = {}) {
      return new Promise((resolve) => {
        assert.equal(onMessage(message, sender, resolve), true);
      });
    },
  };
}

function jsonResponse(data) {
  return {
    ok: true,
    status: 200,
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

test("on-demand Google search reads email, Docs, and Sheets without storing tokens", async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: "SEARCH_GOOGLE_SOURCES",
    query: "budget forecast",
  });

  assert.equal(response.ok, true);
  assert.deepEqual(Array.from(response.items, (item) => item.type), [
    "email",
    "document",
    "spreadsheet",
    "presentation",
  ]);
  assert.match(response.items[0].content, /Budget review email body/);
  assert.match(response.items[1].content, /Budget document details/);
  assert.match(response.items[2].content, /Q1\t120/);
  assert.match(response.items[3].content, /Slide summary/);
  assert.equal(JSON.stringify(response.items[0].sourceRef), JSON.stringify({
    provider: "google",
    kind: "gmail_message",
    id: "message-1",
  }));
  assert.equal(JSON.stringify(response.items[3].sourceRef), JSON.stringify({
    provider: "google",
    kind: "google_presentation",
    id: "slide-1",
  }));
  assert.deepEqual(Array.from(response.items[2].sheetTitles), ["Plan"]);
  assert.ok(harness.requests.every(({ options }) => (
    options.headers.Authorization === "Bearer google-token"
  )));
  assert.ok(harness.requests.every(({ url }) => !url.includes("api-key")));
});

test("Google Slides questions send text only after an explicit request and retain source IDs", async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: "ANALYZE_GOOGLE_SLIDES",
    presentationId: "slide-1",
    prompt: "What is the presentation about?",
  }, {
    url: "https://docs.google.com/presentation/d/slide-1/edit",
  });

  assert.equal(response.ok, true);
  assert.match(response.answer, /budget/);
  const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/generate-text"));
  const body = JSON.parse(request.options.body);
  assert.match(body.context, /Slide summary/);
  assert.deepEqual(body.source_refs, [{
    provider: "google",
    kind: "google_presentation",
    id: "slide-1",
  }]);
});

test("history follow-up re-fetches source content only after the user asks", async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: "FOLLOW_UP_HISTORY",
    prompt: "What was the email asking for?",
    previousPrompt: "Summarize this email",
    sourceRefs: [{ provider: "google", kind: "gmail_message", id: "message-1" }],
  });

  assert.equal(response.ok, true);
  const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/generate-text"));
  const body = JSON.parse(request.options.body);
  assert.match(body.context, /Budget review email body/);
  assert.match(body.context, /Earlier question: Summarize this email/);
  assert.deepEqual(body.source_refs, [{
    provider: "google",
    kind: "gmail_message",
    id: "message-1",
  }]);
});

test("Gmail source search returns selectable email references", async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: "SEARCH_GMAIL_CONTEXT",
    query: "budget report",
  });

  assert.equal(response.ok, true, response.error);
  assert.equal(response.items.length, 1);
  assert.equal(response.items[0].title, "Budget review");
  assert.equal(response.items[0].sourceRef.id, "message-1");
  assert.equal(response.items[0].location, "Inbox");
});

test("Gmail draft analysis includes only explicitly selected email content", async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: "ANALYZE_TEXT",
    text: "Hello",
    instruction: "Write a reply using this email",
    gmailSourceRefs: [{
      provider: "google",
      kind: "gmail_message",
      id: "message-1",
    }],
  }, {
    url: "https://mail.google.com/mail/u/0/#inbox",
  });

  assert.equal(response.ok, true, response.error);
  const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/analyze-text"));
  const body = JSON.parse(request.options.body);
  assert.equal(body.light_formatting, true);
  assert.match(body.context, /Budget review email body/);
  assert.deepEqual(body.source_refs, [
    { provider: "google", kind: "gmail_message", id: "message-1" },
  ]);
});

test("Gmail draft analysis includes a selected local file as context", async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: "ANALYZE_TEXT",
    text: "Draft a reply",
    instruction: "Use the attached notes",
    contextFiles: [{
      name: "source.txt",
      contentBase64: Buffer.from("Quarterly plan details").toString("base64"),
    }],
  }, {
    url: "https://mail.google.com/mail/u/0/#inbox",
  });

  assert.equal(response.ok, true, response.error);
  const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/analyze-text"));
  assert.match(JSON.parse(request.options.body).context, /Quarterly plan details/);
  assert.ok(harness.requests.some(({ url }) => url.endsWith("/api/ai/extract-context-files")));
});

test("Google Sheets preview includes only the selected Gmail messages as context", async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: "GENERATE_GOOGLE_SHEET_EDIT",
    snapshot: {
      spreadsheetId: "sheet-1",
      sheetTitle: "Plan",
      range: "A1:B2",
      values: [["Quarter", "Forecast"], ["Q1", 120]],
    },
    instruction: "Create a forecast based on these emails",
    gmailSourceRefs: [{
      provider: "google",
      kind: "gmail_message",
      id: "message-1",
    }],
  }, {
    url: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
  });

  assert.equal(response.ok, true, response.error);
  const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/edit-range"));
  const body = JSON.parse(request.options.body);
  assert.match(body.context, /Budget review email body/);
  assert.deepEqual(body.source_refs, [
    { provider: "google", kind: "google_spreadsheet", id: "sheet-1" },
    { provider: "google", kind: "gmail_message", id: "message-1" },
  ]);
});

test("Google Sheets workbook generation includes a selected local file as context", async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: "GENERATE_GOOGLE_SPREADSHEET",
    spreadsheetId: "sheet-1",
    destination: "newSpreadsheet",
    instruction: "Build a workbook from my notes",
    contextFiles: [{
      name: "source.txt",
      contentBase64: Buffer.from("Quarterly plan details").toString("base64"),
    }],
  }, {
    url: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
  });

  assert.equal(response.ok, true, response.error);
  const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/generate-spreadsheet"));
  assert.match(JSON.parse(request.options.body).context, /Quarterly plan details/);
  assert.ok(harness.requests.some(({ url }) => url.endsWith("/api/ai/extract-context-files")));
});

test("manifest schedules Gmail indexing and injects Exelidoc in Sheets and Slides", () => {
  assert.ok(fs.existsSync(path.join(__dirname, "..", "icons", "favicon.ico")));
  assert.ok(manifest.web_accessible_resources.some(({ resources, matches }) => (
    resources.includes("icons/favicon.ico")
    && matches.includes("https://mail.google.com/*")
    && matches.includes("https://docs.google.com/*")
  )));
  assert.ok(manifest.permissions.includes("alarms"));
  assert.ok(manifest.content_scripts.some(({ matches, js }) => (
    matches.includes("https://docs.google.com/presentation/*")
    && js.includes("content-scripts/slides.js")
  )));
  assert.ok(manifest.content_scripts.some(({ matches, js }) => (
    matches.includes("https://docs.google.com/spreadsheets/*")
    && js.includes("content-scripts/gsheets.js")
    && js.indexOf("content-scripts/file-context-picker.js")
      < js.indexOf("content-scripts/gsheets.js")
  )));
  assert.ok(manifest.content_scripts.some(({ matches, js }) => (
    matches.includes("https://docs.google.com/document/*")
    && js.includes("content-scripts/gmail-source-picker.js")
    && js.includes("content-scripts/file-context-picker.js")
    && js.indexOf("content-scripts/gmail-source-picker.js")
      < js.indexOf("content-scripts/gdocs.js")
  )));
  assert.ok(manifest.oauth2.scopes.includes("https://www.googleapis.com/auth/gmail.readonly"));
  assert.ok(manifest.oauth2.scopes.includes("https://www.googleapis.com/auth/documents"));
  assert.ok(manifest.oauth2.scopes.includes("https://www.googleapis.com/auth/spreadsheets"));
  assert.equal(manifest.oauth2.scopes.includes("https://www.googleapis.com/auth/presentations.readonly"), false);
  assert.ok(manifest.content_scripts.some(({ matches, js }) => (
    matches.includes("https://docs.google.com/document/*")
    && js.includes("content-scripts/gmail-source-picker.js")
  )));
  assert.ok(manifest.content_scripts.some(({ matches, js }) => (
    matches.includes("https://mail.google.com/*")
    && js.includes("content-scripts/gmail-source-picker.js")
    && js.includes("content-scripts/file-context-picker.js")
  )));
  assert.ok(manifest.content_scripts.some(({ matches, js }) => (
    matches.includes("https://docs.google.com/spreadsheets/*")
    && js.includes("content-scripts/gmail-source-picker.js")
    && js.includes("content-scripts/file-context-picker.js")
  )));
});

test("Google Sheets edits recheck source values and formulas need separate confirmation", async () => {
  const harness = createHarness({
    currentSheetValues: [["Name", "=SUM(B1:B2)"], ["Old", 12]],
  });
  const loaded = await harness.send({
    type: "READ_GOOGLE_SHEET_EDIT_RANGE",
    spreadsheetId: "sheet-1",
    sheetTitle: "Plan",
    range: "A1:B2",
  });
  assert.equal(loaded.ok, true, loaded.error);
  assert.deepEqual(Array.from(loaded.snapshot.values[0]), ["Name", "=SUM(B1:B2)"]);

  const changedFormula = await harness.send({
    type: "APPLY_GOOGLE_SHEET_EDIT",
    snapshot: loaded.snapshot,
    correctedValues: [["Name", "=SUM(B1:B3)"], ["New", 12]],
    confirmFormulaChanges: false,
  });
  assert.equal(changedFormula.ok, false);
  assert.match(changedFormula.error, /confirm/i);
  assert.equal(
    harness.requests.some(({ url }) => url.includes(":batchUpdate")),
    false
  );

  const applied = await harness.send({
    type: "APPLY_GOOGLE_SHEET_EDIT",
    snapshot: loaded.snapshot,
    correctedValues: [["Name", "=SUM(B1:B3)"], ["New", 12]],
    confirmFormulaChanges: true,
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.updatedCells, 2);
  assert.equal(applied.formulaChanges, 1);
  const write = harness.requests.find(({ url }) => url.includes(":batchUpdate"));
  const updates = JSON.parse(write.options.body).requests.map((item) => item.updateCells);
  assert.ok(updates.every((request) => request.range.sheetId === 123));
  assert.ok(updates.some((request) => (
    request.rows[0].values[0].userEnteredValue.stringValue === "New"
  )));
  assert.ok(updates.some((request) => (
    request.rows[0].values[0].userEnteredValue.formulaValue === "=SUM(B1:B3)"
  )));
});

test("Google Sheets formatting previews and applies only reviewed format operations", async () => {
  const harness = createHarness();
  const sender = { url: "https://docs.google.com/spreadsheets/d/sheet-1/edit" };
  const loaded = await harness.send({
    type: "READ_GOOGLE_SHEET_EDIT_RANGE",
    spreadsheetId: "sheet-1",
    sheetTitle: "Plan",
    range: "A1:B2",
  }, sender);
  assert.equal(loaded.ok, true, loaded.error);

  const preview = await harness.send({
    type: "GENERATE_GOOGLE_SHEET_FORMATTING",
    snapshot: loaded.snapshot,
    instruction: "",
    options: {
      scope: "sheet",
      headerStyle: true,
      alternatingRows: true,
      freezeHeaderRow: true,
      autoResizeColumns: true,
      numberFormat: "CURRENCY",
      borders: true,
    },
  }, sender);
  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.scope, "sheet");
  assert.equal(preview.requestCount, 5);
  assert.equal(
    harness.requests.some(({ url }) => url.includes(":batchUpdate")),
    false
  );

  const applied = await harness.send({
    type: "APPLY_GOOGLE_SHEET_FORMATTING",
    snapshot: loaded.snapshot,
    formatting: preview.formatting,
    scope: preview.scope,
  }, sender);
  assert.equal(applied.ok, true, applied.error);
  assert.equal(applied.formattingChanges, 5);
  const write = harness.requests.find(({ url }) => url.includes(":batchUpdate"));
  const requests = JSON.parse(write.options.body).requests;
  assert.ok(requests.some((item) => item.addBanding?.bandedRange.range.sheetId === 123));
  assert.ok(requests.some((item) => (
    item.updateSheetProperties?.properties.gridProperties.frozenRowCount === 1
  )));
  assert.ok(requests.some((item) => (
    item.autoResizeDimensions?.dimensions.endIndex === 26
  )));
  assert.ok(requests.every((item) => !item.updateCells));
  const header = requests.find((item) => item.repeatCell?.range.endRowIndex === 1);
  assert.equal(header.repeatCell.range.endRowIndex, 1);
});

test("Google Sheets custom formatting requests use the authenticated backend preview", async () => {
  const harness = createHarness();
  const sender = { url: "https://docs.google.com/spreadsheets/d/sheet-1/edit" };
  const snapshot = {
    spreadsheetId: "sheet-1",
    sheetTitle: "Plan",
    range: "A1:B2",
    values: [["Quarter", "Forecast"], ["Q1", 120]],
  };
  const response = await harness.send({
    type: "GENERATE_GOOGLE_SHEET_FORMATTING",
    snapshot,
    instruction: "Use a blue header",
    options: { scope: "range" },
  }, sender);
  assert.equal(response.ok, true, response.error);
  assert.equal(response.formatting.headerStyle, true);
  const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/format-range"));
  const body = JSON.parse(request.options.body);
  assert.deepEqual(body.values, [["Quarter", "Forecast"], ["Q1", 120]]);
  assert.equal(body.instruction, "Use a blue header");
  const applied = await harness.send({
    type: "APPLY_GOOGLE_SHEET_FORMATTING",
    snapshot,
    formatting: response.formatting,
    scope: response.scope,
  }, sender);
  assert.equal(applied.ok, true, applied.error);
  const write = harness.requests.find(({ url }) => url.includes(":batchUpdate"));
  const header = JSON.parse(write.options.body).requests.find(
    (item) => item.repeatCell?.range.endRowIndex === 1
  );
  assert.deepEqual(header.repeatCell.range, {
    sheetId: 123,
    startRowIndex: 0,
    endRowIndex: 1,
    startColumnIndex: 0,
    endColumnIndex: 2,
  });
});

test("Google Sheets builder creates reviewed formulas in new tabs without a selected range", async () => {
  const harness = createHarness();
  const sender = { url: "https://docs.google.com/spreadsheets/d/sheet-1/edit" };
  const preview = await harness.send({
    type: "GENERATE_GOOGLE_SPREADSHEET",
    spreadsheetId: "sheet-1",
    destination: "currentSpreadsheet",
    instruction: "Create a monthly budget workbook",
  }, sender);

  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.workbook.sheets[0].title, "Budget");
  assert.equal(preview.formulaCount, 4);
  assert.equal(harness.requests.some(({ url }) => url.includes(":batchUpdate")), false);
  const generation = harness.requests.find(({ url }) => url.endsWith("/api/ai/generate-spreadsheet"));
  assert.equal(JSON.parse(generation.options.body).instruction, "Create a monthly budget workbook");

  const missingConfirmation = await harness.send({
    type: "APPLY_GOOGLE_SPREADSHEET_PLAN",
    spreadsheetId: preview.spreadsheetId,
    destination: preview.destination,
    workbook: preview.workbook,
    confirmFormulaChanges: false,
  }, sender);
  assert.equal(missingConfirmation.ok, false);
  assert.match(missingConfirmation.error, /confirm the reviewed formulas/i);
  assert.equal(harness.requests.some(({ url }) => url.includes(":batchUpdate")), false);

  const applied = await harness.send({
    type: "APPLY_GOOGLE_SPREADSHEET_PLAN",
    spreadsheetId: preview.spreadsheetId,
    destination: preview.destination,
    workbook: preview.workbook,
    confirmFormulaChanges: true,
  }, sender);
  assert.equal(applied.ok, true, applied.error);
  assert.deepEqual(Array.from(applied.tabTitles), ["Budget"]);
  const write = harness.requests.find(({ url }) => url.includes(":batchUpdate"));
  const requests = JSON.parse(write.options.body).requests;
  assert.equal(requests[0].addSheet.properties.title, "Budget");
  assert.equal(requests[0].addSheet.properties.sheetId, 124);
  const cellWrite = requests.find((request) => request.updateCells)?.updateCells;
  assert.equal(cellWrite.rows[1].values[3].userEnteredValue.formulaValue, "=B2-C2");
  assert.equal(cellWrite.rows[2].values[1].userEnteredValue.formulaValue, "=SUM(B2:B2)");
  assert.equal(requests.some((request) => request.deleteSheet), false);
  assert.equal(requests.some((request) => request.addBanding), true);
});

test("Google Sheets builder can create a separate spreadsheet file", async () => {
  const harness = createHarness();
  const sender = { url: "https://docs.google.com/spreadsheets/d/sheet-1/edit" };
  const preview = await harness.send({
    type: "GENERATE_GOOGLE_SPREADSHEET",
    spreadsheetId: "sheet-1",
    destination: "newSpreadsheet",
    instruction: "Create a monthly budget workbook",
  }, sender);
  assert.equal(preview.ok, true, preview.error);

  const applied = await harness.send({
    type: "APPLY_GOOGLE_SPREADSHEET_PLAN",
    spreadsheetId: preview.spreadsheetId,
    destination: preview.destination,
    workbook: preview.workbook,
    confirmFormulaChanges: true,
  }, sender);
  assert.equal(applied.ok, true, applied.error);
  assert.equal(applied.spreadsheetId, "new-book");
  assert.equal(applied.url, "https://docs.google.com/spreadsheets/d/new-book/edit");
  const create = harness.requests.find(({ url }) => url === "https://sheets.googleapis.com/v4/spreadsheets");
  const body = JSON.parse(create.options.body);
  assert.equal(body.properties.title, "Monthly Budget");
  assert.deepEqual(Array.from(body.sheets, (sheet) => sheet.properties.title), ["Budget"]);
});

test("Google Sheets apply stops when the range changed after preview", async () => {
  const harness = createHarness({
    currentSheetValues: [["Current", "=SUM(B1:B2)"], ["Old", 12]],
  });

  test("Google Sheets page can load sheet tabs and generate an edit preview", async () => {
    const harness = createHarness();
    const sender = { url: "https://docs.google.com/spreadsheets/d/sheet-1/edit" };
    const info = await harness.send({
      type: "GET_GOOGLE_SHEET_INFO",
      spreadsheetId: "sheet-1",
    }, sender);
    assert.equal(info.ok, true);
    assert.equal(info.title, "Forecast");
    assert.deepEqual(Array.from(info.sheets, (sheet) => sheet.title), ["Plan"]);

    const result = await harness.send({
      type: "GENERATE_GOOGLE_SHEET_EDIT",
      snapshot: {
        spreadsheetId: "sheet-1",
        sheetTitle: "Plan",
        range: "A1:B1",
        values: [["Name", "Old"]],
      },
      instruction: "Change Old to New",
    }, sender);
    assert.equal(result.ok, true);
    assert.deepEqual(Array.from(result.data.correctedValues[0]), ["Name", "New"]);
    const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/edit-range"));
    const body = JSON.parse(request.options.body);
    assert.deepEqual(body.source_refs, [{
      provider: "google",
      kind: "google_spreadsheet",
      id: "sheet-1",
    }]);
  });

  test("Google Sheets page messages cannot target a different spreadsheet", async () => {
    const harness = createHarness();
    const response = await harness.send({
      type: "GET_GOOGLE_SHEET_INFO",
      spreadsheetId: "sheet-1",
    }, {
      url: "https://docs.google.com/spreadsheets/d/other-sheet/edit",
    });
    assert.equal(response.ok, false);
    assert.match(response.error, /could not be verified/i);
    assert.equal(harness.requests.length, 0);
  });
  const loaded = await harness.send({
    type: "READ_GOOGLE_SHEET_EDIT_RANGE",
    spreadsheetId: "sheet-1",
    sheetTitle: "Plan",
    range: "A1:B2",
  });
  assert.equal(loaded.ok, true, loaded.error);

  const changed = await harness.send({
    type: "APPLY_GOOGLE_SHEET_EDIT",
    snapshot: {
      ...loaded.snapshot,
      values: [["Old", "=SUM(B1:B2)"], ["Old", 12]],
    },
    correctedValues: [["New", "=SUM(B1:B2)"], ["Old", 12]],
  });
  assert.equal(changed.ok, false);
  assert.match(changed.error, /changed after the preview/i);
  assert.equal(
    harness.requests.some(({ url }) => url.includes(":batchUpdate")),
    false
  );
});
