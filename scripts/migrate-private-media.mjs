// Copies legacy public media into the private bucket using a school admin
// session and the temporary, path-scoped migration policies. The account
// password is read from the environment and is never logged.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(repo, '..', '.env.production');
let fileEnv = {};
try {
  const text = fs.readFileSync(envFile, 'utf8');
  fileEnv = Object.fromEntries(
    text.split(/\r?\n/)
      .map(line => line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/))
      .filter(Boolean)
      .map(m => [m[1], m[2].replace(/^["']|["']$/g, '')])
  );
} catch { /* values can also come from the environment. */ }

const url = String(process.env.SUPABASE_URL || fileEnv.VITE_SUPABASE_URL || '').replace(/\/$/, '');
const anonKey = process.env.SUPABASE_ANON_KEY || fileEnv.VITE_SUPABASE_ANON_KEY;
const email = process.env.SECURITY_TEST_EMAIL_ADMIN || 'sec.admin.jss1@test.local';
const password = process.env.SECURITY_TEST_PASSWORD;
const pathsFile = process.env.MEDIA_PATHS_FILE;
const dryRun = process.argv.includes('--dry-run');
if (!url || !anonKey || !password || !pathsFile) {
  console.error('SUPABASE_URL, SUPABASE_ANON_KEY, SECURITY_TEST_PASSWORD and MEDIA_PATHS_FILE are required.');
  process.exit(1);
}

const privatePattern = /^schools\/[^/]+\/(students|gate)\//;
const encodedPath = value => value.split('/').map(encodeURIComponent).join('/');
const objects = JSON.parse(fs.readFileSync(pathsFile, 'utf8'));

const signIn = await fetch(`${url}/auth/v1/token?grant_type=password`, {
  method: 'POST',
  headers: { apikey: anonKey, 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
if (!signIn.ok) throw new Error(`Admin sign-in failed: ${signIn.status}`);
const token = (await signIn.json()).access_token;
const headers = { apikey: anonKey, Authorization: `Bearer ${token}` };

const privateNames = new Set();
async function loadPrivateNames() {
  const prefixes = [...new Set(objects.map(o => String(o.name || o.path || '').split('/').slice(0, -1).join('/')).filter(Boolean))];
  for (const prefix of prefixes) {
    const res = await fetch(`${url}/storage/v1/object/list/tenant-private`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix, limit: 1000, offset: 0 }),
    });
    if (!res.ok) continue;
    for (const item of await res.json()) {
      if (!item?.name) continue;
      const fullName = item.name.startsWith(`${prefix}/`) || !prefix ? item.name : `${prefix}/${item.name}`;
      privateNames.add(fullName);
    }
  }
}
await loadPrivateNames();

async function updateLegacyUrl(objectPath) {
  const table = objectPath.includes('/students/') ? 'students' : 'gate_events';
  const column = table === 'students' ? 'photo_path' : 'thumbprint_path';
  const urlColumn = table === 'students' ? 'photo_url' : 'thumbprint_url';
  const res = await fetch(`${url}/rest/v1/${table}?${column}=eq.${encodeURIComponent(objectPath)}`, {
    method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ [urlColumn]: null }),
  });
  if (!res.ok) throw new Error(`Could not clear legacy ${table} URL: ${res.status}`);
}

let migrated = 0;
for (const object of objects) {
  const objectPath = String(object.name || object.path || '');
  if (!privatePattern.test(objectPath)) continue;
  if (dryRun) { migrated += 1; continue; }

  if (privateNames.has(objectPath)) {
    await updateLegacyUrl(objectPath);
    const existingRemove = await fetch(`${url}/storage/v1/object/tenant-assets`, {
      method: 'DELETE',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: [objectPath] }),
    });
    if (!existingRemove.ok && existingRemove.status !== 404) throw new Error(`Public object removal failed: ${existingRemove.status}`);
    migrated += 1;
    continue;
  }

  const download = await fetch(`${url}/storage/v1/object/public/tenant-assets/${encodedPath(objectPath)}`);
  if (!download.ok) throw new Error(`Could not download a legacy object: ${download.status}`);
  const bytes = new Uint8Array(await download.arrayBuffer());
  const contentType = object.mimetype || object.metadata?.mimetype || download.headers.get('content-type') || 'application/octet-stream';
  const upload = await fetch(`${url}/storage/v1/object/tenant-private/${encodedPath(objectPath)}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': contentType, 'x-upsert': 'true', 'cache-control': '3600' },
    body: bytes,
  });
  if (!upload.ok) throw new Error(`Private upload failed: ${upload.status} ${(await upload.text()).slice(0, 200)}`);

  await updateLegacyUrl(objectPath);
  const remove = await fetch(`${url}/storage/v1/object/tenant-assets`, {
    method: 'DELETE',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [objectPath] }),
  });
  if (!remove.ok && remove.status !== 404) throw new Error(`Public object removal failed: ${remove.status} ${(await remove.text()).slice(0, 200)}`);
  migrated += 1;
}
console.log(`${dryRun ? 'Found' : 'Migrated'} ${migrated} private media object(s).`);
