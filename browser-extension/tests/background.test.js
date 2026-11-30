const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { TextDecoder } = require("node:util");

const backgroundSource = fs.readFileSync(
  path.join(__dirname, "..", "background.js"),
  "utf8"
);
const sender = { url: "https://docs.google.com/document/d/doc-1/edit" };

function documentSnapshot(revisionId, text = "Original text\n") {
  return {
    documentId: "doc-1",
    revisionId,
    body: {
      content: [
        {
          startIndex: 1,
          endIndex: text.length + 1,
          paragraph: {
            elements: [{ textRun: { content: text } }],
          },
        },
      ],
    },
  };
}

function createHarness({ documents, backendStatus = 200, backendData } = {}) {
  let onMessage;
  const requests = [];
  const snapshots = [...(documents || [documentSnapshot("rev-1")])];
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
    storage: { local: { get: async () => ({ sessionToken: "test-session" }) } },
    identity: { getAuthToken: (_options, callback) => callback("google-token") },
  };
  const fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.startsWith("https://gmail.googleapis.com/")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "message-1",
          labelIds: ["INBOX", "CATEGORY_PERSONAL"],
          payload: {
            headers: [
              { name: "Subject", value: "Budget update" },
              { name: "From", value: "person@example.com" },
              { name: "Date", value: "Mon, 1 Jan 2026 12:00:00 +0000" },
            ],
            mimeType: "text/plain",
            body: {
              data: Buffer.from("The budget is approved.").toString("base64url"),
            },
          },
        }),
      };
    }
    if (url.includes(":batchUpdate")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ writeControl: { requiredRevisionId: "rev-2" } }),
      };
    }
    if (url.startsWith("https://docs.googleapis.com/")) {
      const document = snapshots.shift();
      return {
        ok: Boolean(document),
        status: document ? 200 : 404,
        json: async () => document || { error: { message: "No document snapshot" } },
      };
    }
    if (url.endsWith("/api/ai/analyze-text")) {
      return {
        ok: backendStatus < 400,
        status: backendStatus,
        json: async () => backendData || { corrected: "Revised text", suggestions: [] },
      };
    }
    if (url.endsWith("/api/ai/extract-context-files")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ context: "File: budget.csv\nCategory\tAmount\nRent\t1200" }),
      };
    }
    if (url.endsWith("/api/ai/format-document")) {
      return {
        ok: backendStatus < 400,
        status: backendStatus,
        json: async () => backendData || {
          formatting: {
            paragraphStyles: [{
              paragraphIndex: 0,
              textStyle: { foregroundColor: "#1A237E", bold: true },
              paragraphStyle: { namedStyleType: "TITLE" },
            }],
          },
          notes: ["Styled the title."],
        },
      };
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  vm.runInNewContext(backgroundSource, {
    chrome,
    fetch,
    URL,
    console: { info() {}, warn() {}, error() {} },
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
    Blob,
    encodeURIComponent,
    FormData,
    JSON,
    Promise,
    Error,
    String,
    Array,
    Number,
    TextDecoder,
    Uint8Array,
  });

  function send(message) {
    return new Promise((resolve) => {
      assert.equal(onMessage(message, sender, resolve), true);
    });
  }

  return { requests, send };
}

test("analysis returns a preview without writing to Google Docs", async () => {
  const harness = createHarness({
    documents: [documentSnapshot("rev-1", "\n  Original text  \n\n")],
  });
  const result = await harness.send({
    type: "ANALYZE_GOOGLE_DOC",
    documentId: "doc-1",
    instruction: "Rewrite this",
  });

  assert.equal(result.ok, true, result.error);
  assert.equal(result.correctedText, "Revised text");
  assert.equal(result.revisionId, "rev-1");
  const analysis = harness.requests.find(({ url }) => url.endsWith("/api/ai/analyze-text"));
  assert.equal(JSON.parse(analysis.options.body).text, "\n  Original text  \n");
  assert.equal(
    JSON.parse(analysis.options.body).source_url,
    "https://docs.google.com/document/d/doc-1/edit"
  );
  assert.deepEqual(JSON.parse(analysis.options.body).source_refs, [
    { provider: "google", kind: "google_document", id: "doc-1" },
  ]);
  assert.deepEqual(JSON.parse(analysis.options.body).source_urls, [
    "https://docs.google.com/document/d/doc-1/edit",
  ]);
  assert.equal("history_ids" in JSON.parse(analysis.options.body), false);
  assert.equal(harness.requests.some(({ url }) => url.includes(":batchUpdate")), false);
});

test("Docs analysis includes only selected Gmail context and source references", async () => {
  const harness = createHarness({
    documents: [documentSnapshot("rev-1", "Original document\n")],
  });
  const result = await harness.send({
    type: "ANALYZE_GOOGLE_DOC",
    documentId: "doc-1",
    instruction: "Use the email to update this",
    gmailSourceRefs: [{
      provider: "google",
      kind: "gmail_message",
      id: "message-1",
    }],
  });

  assert.equal(result.ok, true, result.error);
  const analysis = harness.requests.find(({ url }) => url.endsWith("/api/ai/analyze-text"));
  const body = JSON.parse(analysis.options.body);
  assert.match(body.context, /The budget is approved/);
  assert.equal(body.light_formatting, true);
  assert.deepEqual(body.source_refs, [
    { provider: "google", kind: "google_document", id: "doc-1" },
    { provider: "google", kind: "gmail_message", id: "message-1" },
  ]);
  assert.deepEqual(body.source_urls, [
    "https://docs.google.com/document/d/doc-1/edit",
    "https://mail.google.com/mail/#all/message-1",
  ]);
});

test("Docs analysis uploads selected local files only for the requested preview", async () => {
  const harness = createHarness({
    documents: [documentSnapshot("rev-1", "Original document\n")],
  });
  const fileBytes = Buffer.from("Category,Amount\nRent,1200");
  const result = await harness.send({
    type: "ANALYZE_GOOGLE_DOC",
    documentId: "doc-1",
    instruction: "Use the budget details",
    contextFiles: [{
      name: "budget.csv",
      contentBase64: fileBytes.toString("base64"),
    }],
  });

  assert.equal(result.ok, true, result.error);
  const extractionIndex = harness.requests.findIndex(({ url }) => url.endsWith("/api/ai/extract-context-files"));
  const analysisIndex = harness.requests.findIndex(({ url }) => url.endsWith("/api/ai/analyze-text"));
  assert.ok(extractionIndex >= 0);
  assert.ok(analysisIndex > extractionIndex);
  const uploaded = harness.requests[extractionIndex].options.body.get("files");
  assert.equal(uploaded.name, "budget.csv");
  assert.deepEqual(Buffer.from(await uploaded.arrayBuffer()), fileBytes);
  const request = JSON.parse(harness.requests[analysisIndex].options.body);
  assert.match(request.context, /File: budget\.csv/);
  assert.match(request.context, /Rent\t1200/);
});

test("apply requires the preview revision and writes with a revision guard", async () => {
  const harness = createHarness({
    documents: [documentSnapshot("rev-1", "Original text\n")],
  });
  const result = await harness.send({
    type: "APPLY_GOOGLE_DOC_EDIT",
    documentId: "doc-1",
    text: "Revised text",
    revisionId: "rev-1",
  });

  assert.equal(result.ok, true);
  assert.equal(result.previousText, "Original text");
  assert.equal(result.revisionId, "rev-2");
  const write = harness.requests.find(({ url }) => url.includes(":batchUpdate"));
  assert.ok(write);
  assert.equal(JSON.parse(write.options.body).writeControl.requiredRevisionId, "rev-1");
});

test("apply sends lightweight text and paragraph formatting to Google Docs", async () => {
  const harness = createHarness({
    documents: [documentSnapshot("rev-1", "Original text\n")],
  });
  const result = await harness.send({
    type: "APPLY_GOOGLE_DOC_EDIT",
    documentId: "doc-1",
    text: "Hello world.\nFirst item\n😀 item",
    revisionId: "rev-1",
    formatting: {
      boldRanges: [{ start: 6, end: 11 }, { start: 24, end: 26 }],
      blocks: [
        { type: "paragraph", start: 0, end: 12 },
        {
          type: "list",
          start: 13,
          end: 31,
          items: [{ start: 13, end: 23 }, { start: 24, end: 31 }],
        },
      ],
    },
  });

  assert.equal(result.ok, true);
  const write = harness.requests.find(({ url }) => url.includes(":batchUpdate"));
  const requests = JSON.parse(write.options.body).requests;
  assert.ok(requests.some(({ updateTextStyle }) => (
    updateTextStyle?.range.startIndex === 25
    && updateTextStyle.range.endIndex === 27
    && updateTextStyle.textStyle.bold
  )));
  assert.ok(requests.some(({ createParagraphBullets }) => (
    createParagraphBullets?.range.startIndex === 14
    && createParagraphBullets.range.endIndex === 33
  )));
  assert.ok(requests.some(({ updateParagraphStyle }) => (
    updateParagraphStyle?.paragraphStyle.spaceBelow.magnitude === 6
  )));
});

test("apply stops when the document changed after preview generation", async () => {
  const harness = createHarness({
    documents: [documentSnapshot("rev-2", "Newer text\n")],
  });
  const result = await harness.send({
    type: "APPLY_GOOGLE_DOC_EDIT",
    documentId: "doc-1",
    text: "Stale replacement",
    revisionId: "rev-1",
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /document changed after the preview/i);
  assert.equal(harness.requests.some(({ url }) => url.includes(":batchUpdate")), false);
});

test("backend errors do not produce a document write", async () => {
  const harness = createHarness({
    backendStatus: 502,
    backendData: { error: "AI provider is unavailable" },
  });
  const result = await harness.send({
    type: "ANALYZE_GOOGLE_DOC",
    documentId: "doc-1",
    instruction: "Rewrite this",
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /AI provider is unavailable/);
  assert.equal(harness.requests.some(({ url }) => url.includes(":batchUpdate")), false);
});

test("Google Docs formatting preview applies reviewed styles without replacing document text", async () => {
  const harness = createHarness({
    documents: [
      documentSnapshot("rev-1", "Quarterly Report\n"),
      documentSnapshot("rev-1", "Quarterly Report\n"),
    ],
  });
  const preview = await harness.send({
    type: "PREVIEW_GOOGLE_DOC_FORMATTING",
    documentId: "doc-1",
    quickOptions: ["title", "body"],
    instruction: "",
  });

  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.revisionId, "rev-1");
  assert.equal(harness.requests.some(({ url }) => url.includes(":batchUpdate")), false);

  const applied = await harness.send({
    type: "APPLY_GOOGLE_DOC_FORMATTING",
    documentId: "doc-1",
    formatting: preview.formatting,
    revisionId: preview.revisionId,
  });
  assert.equal(applied.ok, true, applied.error);
  const write = harness.requests.find(({ url }) => url.includes(":batchUpdate"));
  const body = JSON.parse(write.options.body);
  assert.equal(body.writeControl.requiredRevisionId, "rev-1");
  assert.equal(body.requests.some((request) => "insertText" in request || "deleteContentRange" in request), false);
  assert.equal(body.requests.some((request) => request.updateTextStyle?.textStyle.weightedFontFamily?.fontFamily === "Arial"), true);
  assert.equal(body.requests.some((request) => request.updateParagraphStyle?.paragraphStyle.namedStyleType === "TITLE"), true);
  assert.equal(body.requests.some((request) => request.updateTextStyle?.textStyle.fontSize?.magnitude === 24), true);
});

test("custom Google Docs formatting is based on paragraphs and rejects stale previews", async () => {
  const harness = createHarness({
    documents: [
      documentSnapshot("rev-1", "Quarterly Report\n"),
      documentSnapshot("rev-2", "A newer document\n"),
    ],
  });
  const preview = await harness.send({
    type: "PREVIEW_GOOGLE_DOC_FORMATTING",
    documentId: "doc-1",
    quickOptions: [],
    instruction: "Style the title in dark blue",
  });

  assert.equal(preview.ok, true, preview.error);
  const request = harness.requests.find(({ url }) => url.endsWith("/api/ai/format-document"));
  assert.deepEqual(JSON.parse(request.options.body).paragraphs, ["Quarterly Report"]);
  const applied = await harness.send({
    type: "APPLY_GOOGLE_DOC_FORMATTING",
    documentId: "doc-1",
    formatting: preview.formatting,
    revisionId: preview.revisionId,
  });

  assert.equal(applied.ok, false);
  assert.match(applied.error, /document changed after the formatting preview/i);
  assert.equal(harness.requests.some(({ url }) => url.includes(":batchUpdate")), false);
});
