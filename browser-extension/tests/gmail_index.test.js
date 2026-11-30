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

function createIndexedDb() {
  const databases = new Map();
  return {
    databases,
    open(name) {
      const request = {};
      queueMicrotask(() => {
        let records = databases.get(name);
        const isNew = !records;
        if (!records) {
          records = new Map();
          databases.set(name, records);
        }
        const database = {
          objectStoreNames: { contains: () => true },
          createObjectStore() {},
          transaction() {
            const transaction = {
              objectStore() {
                return {
                  put(record) { records.set(record.id, record); },
                  delete(id) { records.delete(id); },
                  getAll() {
                    const result = {};
                    queueMicrotask(() => {
                      result.result = Array.from(records.values());
                      result.onsuccess?.();
                    });
                    return result;
                  },
                  count() {
                    const result = {};
                    queueMicrotask(() => {
                      result.result = records.size;
                      result.onsuccess?.();
                    });
                    return result;
                  },
                };
              },
            };
            queueMicrotask(() => transaction.oncomplete?.());
            return transaction;
          },
          close() {},
        };
        request.result = database;
        if (isNew) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
    deleteDatabase(name) {
      const request = {};
      queueMicrotask(() => {
        databases.delete(name);
        request.onsuccess?.();
      });
      return request;
    },
  };
}

function createHarness({
  paginate = false,
  existingAlarmPeriod = null,
  sessionToken = null,
} = {}) {
  let onMessage;
  let onStartup;
  let onAlarm;
  const data = { googleDataConnected: true };
  if (sessionToken) data.sessionToken = sessionToken;
  const alarms = [];
  const requestedScopes = [];
  const requests = [];
  const indexedDB = createIndexedDb();
  if (existingAlarmPeriod) {
    alarms.push({
      name: "exelidoc-gmail-inbox-scan",
      options: { periodInMinutes: existingAlarmPeriod },
    });
  }
  const messageBody = Buffer.from("The requested budget report is attached.").toString("base64url");
  const chrome = {
    runtime: {
      getManifest: () => ({ oauth2: { client_id: "test-client" } }),
      onMessage: { addListener(callback) { onMessage = callback; } },
      onInstalled: { addListener() {} },
      onStartup: { addListener(callback) { onStartup = callback; } },
      lastError: null,
    },
    storage: {
      local: {
        get(keys, callback) {
          const result = {};
          const requested = Array.isArray(keys) ? keys : [keys];
          requested.forEach((key) => {
            if (Object.prototype.hasOwnProperty.call(data, key)) result[key] = data[key];
          });
          if (callback) {
            callback(result);
            return;
          }
          return Promise.resolve(result);
        },
        set(values, callback) {
          Object.assign(data, values);
          callback?.();
          return Promise.resolve();
        },
        remove(keys, callback) {
          (Array.isArray(keys) ? keys : [keys]).forEach((key) => delete data[key]);
          callback?.();
          return Promise.resolve();
        },
      },
    },
    identity: {
      getAuthToken: (options, callback) => {
        requestedScopes.push(...Array.from(options.scopes));
        callback("google-token");
      },
      clearAllCachedAuthTokens(callback) { callback(); },
    },
    alarms: {
      onAlarm: { addListener(callback) { onAlarm = callback; } },
      create(name, options) {
        const index = alarms.findIndex((alarm) => alarm.name === name);
        const alarm = { name, options };
        if (index >= 0) alarms[index] = alarm;
        else alarms.push(alarm);
      },
      get: async (name) => alarms.find((alarm) => alarm.name === name) || null,
      clear: async (name) => {
        const index = alarms.findIndex((alarm) => alarm.name === name);
        if (index >= 0) alarms.splice(index, 1);
        return index >= 0;
      },
    },
  };
  const fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    const parsedUrl = new URL(url);
    const pathname = parsedUrl.pathname;
    if (pathname === "/api/google/gmail/status") {
      return jsonResponse({
        sync: { enabled: false, message_count: 0 },
        account_id: "user-1",
      });
    }
    if (pathname === "/api/google/gmail/consent") {
      return jsonResponse({
        sync: { enabled: true, message_count: 0 },
        account_id: "user-1",
      });
    }
    if (pathname === "/api/google/gmail/messages") {
      return jsonResponse({ uploaded: 1, deleted: 0 });
    }
    if (pathname === "/api/preferences") {
      return jsonResponse({
        account_id: "user-1",
        preferences: { sheets_launcher_position: { x: 0.25, y: 0.75 } },
      });
    }
    if (pathname === "/api/preferences/sheets-launcher") {
      return jsonResponse({ account_id: "user-1", preferences: {} });
    }
    if (pathname === "/api/google/gmail") {
      return { ok: true, status: 204, json: async () => ({}) };
    }
    if (pathname.endsWith("/users/me/profile")) return jsonResponse({ historyId: "100" });
    if (pathname.endsWith("/users/me/messages") && !parsedUrl.searchParams.has("format")) {
      if (paginate && parsedUrl.searchParams.get("pageToken") === "next") {
        return jsonResponse({ messages: [{ id: "message-2" }] });
      }
      return jsonResponse({
        messages: [{ id: "message-1" }],
        ...(paginate ? { nextPageToken: "next" } : {}),
      });
    }
    if (
      pathname.endsWith("/users/me/messages/message-1")
      || pathname.endsWith("/users/me/messages/message-2")
    ) {
      const messageId = pathname.endsWith("message-2") ? "message-2" : "message-1";
      return jsonResponse({
        id: messageId,
        threadId: "thread-1",
        internalDate: "1767225600000",
        labelIds: ["INBOX"],
        snippet: "Budget report attached",
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "Subject", value: "Budget report" },
            { name: "From", value: "person@example.com" },
            { name: "Date", value: "Thu, 1 Jan 2026 00:00:00 +0000" },
          ],
          body: { data: messageBody },
        },
      });
    }
    if (pathname.endsWith("/users/me/history")) {
      return jsonResponse({ historyId: "100", history: [] });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  vm.runInNewContext(backgroundSource, {
    chrome,
    fetch,
    indexedDB,
    URL,
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
    queueMicrotask,
    console: { info() {}, warn() {}, error() {} },
    encodeURIComponent,
    JSON,
    Promise,
    Error,
    String,
    Array,
    Number,
    Set,
  });

  return {
    data,
    alarms,
    requests,
    indexedDB,
    requestedScopes,
    async send(message) {
      return new Promise((resolve) => {
        assert.equal(onMessage(message, {}, resolve), true);
      });
    },
    async startup() {
      onStartup();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    triggerAlarm(name) {
      onAlarm({ name });
    },
  };
}

function jsonResponse(data) {
  return { ok: true, status: 200, json: async () => data };
}

test("inbox scan indexes message text locally and never calls the AI backend", async () => {
  const harness = createHarness();
  const result = await harness.send({ type: "SCAN_GMAIL_NOW" });

  assert.equal(result.ok, true);
  assert.equal(result.scan.status, "ready");
  assert.equal(result.scan.indexedCount, 1);
  const database = harness.indexedDB.databases.get("exelidoc-gmail-index");
  const indexedMessage = Array.from(database.values())[0];
  assert.match(indexedMessage.body, /budget report is attached/i);
  assert.equal(harness.requests.some(({ url }) => url.includes("onrender.com")), false);
});

test("initial inbox scan paginates before marking the index ready", async () => {
  const harness = createHarness({ paginate: true });
  const firstPage = await harness.send({ type: "SCAN_GMAIL_NOW" });
  assert.equal(firstPage.scan.status, "scanning");
  assert.equal(firstPage.scan.indexedCount, 1);

  const secondPage = await harness.send({ type: "SCAN_GMAIL_NOW" });
  assert.equal(secondPage.scan.status, "ready");
  assert.equal(secondPage.scan.indexedCount, 2);
  assert.equal(
    harness.indexedDB.databases.get("exelidoc-gmail-index").size,
    2
  );
});

test("Gmail account sync requires opt-in, migrates local messages, and survives Google disconnect", async () => {
  const harness = createHarness({ sessionToken: "exelidoc-session" });
  const scan = await harness.send({ type: "SCAN_GMAIL_NOW" });
  assert.equal(scan.scan.status, "ready");

  const enabled = await harness.send({ type: "ENABLE_GMAIL_ACCOUNT_SYNC" });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.syncedCount, 1);
  const consent = harness.requests.find(({ url }) => url.endsWith("/api/google/gmail/consent"));
  assert.deepEqual(JSON.parse(consent.options.body), { enabled: true, acknowledged: true });
  const upload = harness.requests.find(({ url }) => url.endsWith("/api/google/gmail/messages"));
  const body = JSON.parse(upload.options.body);
  assert.equal(body.messages.length, 1);
  assert.match(body.messages[0].body, /budget report is attached/i);

  const disconnected = await harness.send({ type: "DISCONNECT_GOOGLE_DATA" });
  assert.equal(disconnected.ok, true);
  assert.equal(harness.indexedDB.databases.has("exelidoc-gmail-index"), false);
  assert.equal(harness.requests.some(({ url }) => url.endsWith("/api/google/gmail")), false);
});

test("user can delete Gmail content saved to the Exelidoc account", async () => {
  const harness = createHarness({ sessionToken: "exelidoc-session" });
  const result = await harness.send({ type: "DELETE_GMAIL_ACCOUNT_SYNC" });

  assert.equal(result.ok, true);
  assert.equal(harness.data.gmailCloudSyncEnabled, false);
  assert.ok(harness.requests.some(({ url, options }) => (
    url.endsWith("/api/google/gmail") && options.method === "DELETE"
  )));
});

test("Sheets launcher preferences load and save through the signed-in account", async () => {
  const harness = createHarness({ sessionToken: "exelidoc-session" });

  const loaded = await harness.send({ type: "GET_ACCOUNT_PREFERENCES" });
  assert.equal(loaded.accountId, "user-1");
  assert.deepEqual(loaded.position, { x: 0.25, y: 0.75 });

  const saved = await harness.send({
    type: "SAVE_SHEETS_LAUNCHER_POSITION",
    position: { x: 0.5, y: 0.4 },
  });
  assert.equal(saved.synced, true);
  assert.equal(saved.accountId, "user-1");
  const update = harness.requests.find(({ url }) => url.endsWith("/api/preferences/sheets-launcher"));
  assert.equal(update.options.method, "PUT");
  assert.deepEqual(JSON.parse(update.options.body), { position: { x: 0.5, y: 0.4 } });
});

test("scheduled alarm is restored after startup and disconnect deletes local index", async () => {
  const harness = createHarness();
  await harness.startup();
  assert.equal(harness.alarms.length, 1);
  assert.equal(harness.alarms[0].options.periodInMinutes, 5);

  await harness.send({ type: "SCAN_GMAIL_NOW" });
  assert.ok(harness.indexedDB.databases.has("exelidoc-gmail-index"));

  const disconnected = await harness.send({ type: "DISCONNECT_GOOGLE_DATA" });
  assert.equal(disconnected.ok, true);
  assert.equal(harness.indexedDB.databases.has("exelidoc-gmail-index"), false);
  assert.equal(harness.data.googleDataConnected, undefined);
  assert.equal(harness.data.googleAccessConfigVersion, undefined);
  assert.equal(harness.alarms.length, 0);
});

test("startup upgrades an old inbox alarm to a five-minute refresh", async () => {
  const harness = createHarness({ existingAlarmPeriod: 15 });
  await harness.startup();

  assert.equal(harness.alarms.length, 1);
  assert.equal(harness.alarms[0].options.periodInMinutes, 5);
});

test("reconnecting Google preserves the existing local inbox index", async () => {
  const harness = createHarness();
  await harness.send({ type: "SCAN_GMAIL_NOW" });
  const beforeSetup = await harness.send({ type: "GET_GMAIL_SCAN_STATUS" });
  assert.equal(beforeSetup.connected, true);
  assert.equal(beforeSetup.accessConfigured, false);

  const result = await harness.send({ type: "CONNECT_GOOGLE_DATA" });

  assert.equal(result.ok, true);
  assert.equal(
    harness.indexedDB.databases.get("exelidoc-gmail-index").size,
    1
  );
  assert.ok(harness.requestedScopes.includes("https://www.googleapis.com/auth/gmail.readonly"));
  assert.ok(harness.requestedScopes.includes("https://www.googleapis.com/auth/spreadsheets"));
  assert.ok(harness.requestedScopes.includes("https://www.googleapis.com/auth/documents"));
  assert.equal(harness.data.googleAccessConfigVersion, 2);
  const afterSetup = await harness.send({ type: "GET_GMAIL_SCAN_STATUS" });
  assert.equal(afterSetup.accessConfigured, true);
});
