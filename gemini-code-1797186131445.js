const SHEETS = ['users', 'patients', 'catalogue', 'orders', 'inventory', 'expenses', 'audit_logs', 'idempotency_keys'];

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const props = PropertiesService.getScriptProperties();

    if (body.action === 'VERIFY_AND_BOOTSTRAP') {
      const expectedSecret = props.getProperty('SETUP_SECRET') || 'MKOMBOZI2026';
      if (body.setupKey !== expectedSecret) {
        return jsonOut({ ok: false, error: 'Invalid Laboratory Provisioning Key' });
      }
      ensureSheetsExist();
      const apiToken = props.getProperty('API_SESSION_TOKEN') || Utilities.getUuid();
      props.setProperty('API_SESSION_TOKEN', apiToken);

      return jsonOut({
        ok: true,
        apiToken: apiToken,
        bootstrap: readAllTables()
      });
    }

    const validToken = props.getProperty('API_SESSION_TOKEN');
    if (!validToken || body.apiToken !== validToken) {
      return jsonOut({ ok: false, error: 'Unauthorized API Token' });
    }

    if (body.action === 'SYNC_BATCH') {
      ensureSheetsExist();
      const lock = LockService.getScriptLock();
      lock.waitLock(15000);
      try {
        const acknowledgedIds = [];
        const ops = body.operations || [];
        ops.forEach((op) => {
          if (!isDuplicateOperation(op.idempotencyKey)) {
            upsertJsonRow(op.storeName, op.payload);
            recordIdempotencyKey(op.idempotencyKey);
          }
          acknowledgedIds.push(op.id);
        });

        return jsonOut({
          ok: true,
          acknowledgedIds: acknowledgedIds,
          serverUpdates: readAllTables()
        });
      } finally {
        lock.releaseLock();
      }
    }

    if (body.action === 'SEND_NEXTSMS_REPORT') {
      const authHeader = props.getProperty('NEXTSMS_AUTH_HEADER');
      const senderId = props.getProperty('NEXTSMS_SENDER_ID') || 'MKOMBOZI';
      if (!authHeader) {
        return jsonOut({ ok: false, error: 'NEXTSMS_AUTH_HEADER not configured in Script Properties.' });
      }

      const order = body.order;
      const token = Utilities.base64EncodeWebSafe(order.id + ':' + order.patientId + ':' + Date.now());
      const portalUrl = ScriptApp.getService().getUrl() + '?reportToken=' + token + '&orderId=' + encodeURIComponent(order.id);
      const message = `Habari ${order.patientName}, majibu yako ya maabara (${order.id}) yako tayari. Pakua ripoti salama ya PDF hapa: ${portalUrl}`;

      const smsRes = UrlFetchApp.fetch('https://messaging-service.co.tz/api/sms/v1/text/single', {
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: authHeader },
        payload: JSON.stringify({
          from: senderId,
          to: order.patientPhone,
          text: message
        }),
        muteHttpExceptions: true
      });

      const code = smsRes.getResponseCode();
      if (code >= 200 && code < 300) {
        return jsonOut({ ok: true, status: code });
      }
      return jsonOut({ ok: false, error: 'NextSMS HTTP ' + code + ': ' + smsRes.getContentText() });
    }

    return jsonOut({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return jsonOut({ ok: false, error: err.message });
  }
}

function doGet(e) {
  if (e.parameter && e.parameter.orderId && e.parameter.reportToken) {
    ensureSheetsExist();
    const orders = readTable('orders');
    const order = orders.find((o) => o.id === e.parameter.orderId);
    if (!order || order.resultStatus !== 'Approved') {
      return HtmlService.createHtmlOutput('<h3>Report not found or awaiting approval.</h3>');
    }
    const rows = order.tests.map((t) =>
      `<tr><td>${t.name}</td><td><b>${t.resultValue}</b></td><td>${t.flag}</td><td>${t.refRange} ${t.unit}</td></tr>`
    ).join('');
    return HtmlService.createHtmlOutput(`
      <div style="font-family:Arial,sans-serif;max-width:720px;margin:24px auto;padding:20px;border:1px solid #cbd5e1;border-radius:8px;">
        <h2 style="color:#0A2540;">MKOMBOZI MEDICAL LABORATORY — VERIFIED REPORT</h2>
        <p><b>Patient:</b> ${order.patientName} (${order.patientId}) | <b>Order:</b> ${order.id}</p>
        <table border="1" cellpadding="8" cellspacing="0" width="100%" style="border-collapse:collapse;">
          <tr style="background:#0A2540;color:#fff;"><th>Test</th><th>Result</th><th>Flag</th><th>Reference</th></tr>
          ${rows}
        </table>
        <p style="margin-top:16px;"><b>Verified By:</b> ${order.approvedBy} (${order.approvedAt})</p>
        <button onclick="window.print()" style="padding:10px 16px;background:#0D9488;color:#fff;border:none;border-radius:6px;cursor:pointer;">Download / Print PDF</button>
      </div>
    `);
  }
  return jsonOut({ ok: true, service: 'Mkombozi LIMS API Online' });
}

function ensureSheetsExist() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  SHEETS.forEach((name) => {
    let sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.appendRow(['id', 'updatedAt', 'json_payload']);
    }
  });
}

function upsertJsonRow(sheetName, record) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(sheetName);
  if (!sh) return;
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]) === String(record.id)) {
      const existing = JSON.parse(data[i][2]);
      if (new Date(record.updatedAt) >= new Date(existing.updatedAt)) {
        sh.getRange(i + 1, 2, 1, 2).setValues([[record.updatedAt, JSON.stringify(record)]]);
      }
      return;
    }
  }
  sh.appendRow([record.id, record.updatedAt || new Date().toISOString(), JSON.stringify(record)]);
}

function isDuplicateOperation(key) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('idempotency_keys');
  return sh.getDataRange().getValues().some((r) => r[0] === key);
}

function recordIdempotencyKey(key) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('idempotency_keys');
  sh.appendRow([key, new Date().toISOString(), '{}']);
}

function readTable(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) return [];
  return sh.getDataRange().getValues().slice(1).map((r) => JSON.parse(r[2]));
}

function readAllTables() {
  const out = {};
  ['users', 'patients', 'catalogue', 'orders', 'inventory', 'expenses', 'audit_logs'].forEach((t) => {
    out[t] = readTable(t);
  });
  return out;
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}