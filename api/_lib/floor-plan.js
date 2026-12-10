// Floor plan upload helpers: validation (pure) and private-bucket storage calls (service role).
// The service role key is only ever read here, on the server. Nothing here logs file contents.

const BUCKET = 'floor_plans';
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_OBJECT_NAME = 100;
const MAX_ORIGINAL_NAME = 255;
const ALLOWED_MIME = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
];

// Safe object name: no path separators, only [A-Za-z0-9._-], at most 100 characters.
// The extension is kept when the name has to be cut.
function sanitiseObjectName(name) {
  let base = String(name == null ? '' : name).split(/[\\/]/).pop();
  base = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!base || /^[._-]*$/.test(base)) base = 'floor-plan';
  if (base.length > MAX_OBJECT_NAME) {
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 && base.length - dot <= 10 ? base.slice(dot) : '';
    base = base.slice(0, MAX_OBJECT_NAME - ext.length) + ext;
  }
  return base;
}

// With a short suffix before the extension, still within 100 characters.
function withSuffix(name, suffix) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const room = MAX_OBJECT_NAME - ext.length - suffix.length - 1;
  return `${stem.slice(0, Math.max(room, 1))}-${suffix}${ext}`;
}

// The client's file name for the team: no path, no control characters, capped.
function cleanOriginalName(name) {
  const base = String(name == null ? '' : name)
    .split(/[\\/]/)
    .pop()
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return (base || 'floor-plan').slice(0, MAX_ORIGINAL_NAME);
}

// What the first bytes say the file is: 'pdf' | 'jpeg' | 'png' | 'webp' | null.
function detectKind(head) {
  const b = head || [];
  const at = (i, ...vals) => vals.every((v, k) => b[i + k] === v);
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'pdf'; // %PDF-
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp'; // RIFF....WEBP
  return null;
}

const KIND_FOR_MIME = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

// Metadata check (used before an upload starts): size and declared type.
function validateMeta({ size, mimeType }) {
  const n = Number(size);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, code: 'empty', error: 'That file is empty.' };
  if (n > MAX_BYTES) return { ok: false, code: 'too_large', error: 'That file is over 15 MB.' };
  if (!ALLOWED_MIME.includes(String(mimeType || '').toLowerCase())) {
    return { ok: false, code: 'bad_type', error: 'Please attach a PDF or an image (JPEG, PNG, WebP or HEIC).' };
  }
  return { ok: true };
}

// Full check on what is actually stored: size, declared type and the first bytes.
// HEIC/HEIF has no signature check (allowed by type only).
function validateStored({ size, mimeType, head }) {
  const meta = validateMeta({ size, mimeType });
  if (!meta.ok) return meta;
  const want = KIND_FOR_MIME[String(mimeType).toLowerCase()];
  if (want && detectKind(head) !== want) {
    return { ok: false, code: 'bad_content', error: 'That file does not look like a real PDF or image.' };
  }
  return { ok: true };
}

// ---------- Storage (private bucket, service role) ----------

function storageBase() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  return `${url}/storage/v1`;
}

function authHeaders(extra = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return { apikey: key, Authorization: `Bearer ${key}`, ...extra };
}

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

async function storageError(res, what) {
  let msg = '';
  try {
    const j = await res.json();
    msg = j.message || j.error || '';
  } catch {}
  const err = new Error(`Storage ${what} failed (${res.status})${msg ? `: ${String(msg).slice(0, 200)}` : ''}`);
  err.status = res.status;
  return err;
}

// One-time upload URL for exactly this path (upsert off). The browser sends the file straight to
// storage with it: the function body limit (4.5 MB) is below the 15 MB allowed.
async function createSignedUpload(path) {
  const res = await fetch(`${storageBase()}/object/upload/sign/${BUCKET}/${encPath(path)}`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json', 'x-upsert': 'false' }),
    body: '{}',
  });
  if (!res.ok) throw await storageError(res, 'signed upload');
  const data = await res.json();
  const token = data.token || new URL(data.url, 'http://x').searchParams.get('token');
  if (!token) throw new Error('Storage did not return an upload token');
  return {
    uploadUrl: `${storageBase()}/object/upload/sign/${BUCKET}/${encPath(path)}?token=${encodeURIComponent(token)}`,
  };
}

// Size, stored type and the first 16 bytes of an object, without downloading all of it.
async function readObjectHead(path) {
  const res = await fetch(`${storageBase()}/object/authenticated/${BUCKET}/${encPath(path)}`, {
    headers: authHeaders({ Range: 'bytes=0-15' }),
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok && res.status !== 206) throw await storageError(res, 'read');
  let size = Number(res.headers.get('content-length'));
  const range = /\/(\d+)$/.exec(res.headers.get('content-range') || '');
  if (range) size = Number(range[1]);
  const chunks = [];
  let got = 0;
  const reader = res.body.getReader();
  while (got < 16) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
  }
  try { await reader.cancel(); } catch {}
  const head = Array.from(Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, 16));
  return { size, mimeType: (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), head };
}

async function deleteObjects(paths) {
  if (!paths.length) return;
  const res = await fetch(`${storageBase()}/object/${BUCKET}`, {
    method: 'DELETE',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefixes: paths }),
  });
  if (!res.ok) throw await storageError(res, 'delete');
}

async function listFolder(prefix) {
  const res = await fetch(`${storageBase()}/object/list/${BUCKET}`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefix, limit: 100 }),
  });
  if (!res.ok) throw await storageError(res, 'list');
  const rows = await res.json();
  return Array.isArray(rows) ? rows.map((r) => r.name).filter(Boolean) : [];
}

module.exports = {
  BUCKET,
  MAX_BYTES,
  ALLOWED_MIME,
  sanitiseObjectName,
  withSuffix,
  cleanOriginalName,
  detectKind,
  validateMeta,
  validateStored,
  createSignedUpload,
  readObjectHead,
  deleteObjects,
  listFolder,
};
