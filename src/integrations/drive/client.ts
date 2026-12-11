import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env } from "../../config/env.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { getObjectBytes } from "../storage/r2.js";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const TOKEN_API = "https://oauth2.googleapis.com/token";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const DRIVE_SCOPE = "openid email https://www.googleapis.com/auth/drive.file";
const GOOGLE_ERROR_LIMIT = 400;

interface DriveConnectionRow {
  workspace_id: string;
  owner_id: string;
  account_email: string | null;
  folder_id: string;
  folder_url: string | null;
  refresh_token_ciphertext: string;
  refresh_token_iv: string;
  refresh_token_tag: string;
}

interface DriveOAuthStateRow {
  workspace_id: string;
  user_id: string;
}

interface DriveFile {
  id: string;
  name?: string;
  mimeType?: string;
  size?: string;
  webViewLink?: string;
}

interface DriveTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} no está configurada`);
  return value;
}

export function isDriveConfigured(): boolean {
  return Boolean(
    env.DRIVE_CLIENT_ID &&
      env.DRIVE_CLIENT_SECRET &&
      env.DRIVE_REDIRECT_URI &&
      env.DRIVE_TOKEN_ENCRYPTION_KEY,
  );
}

export function ensureDriveConfigured(): void {
  required(env.DRIVE_CLIENT_ID, "DRIVE_CLIENT_ID");
  required(env.DRIVE_CLIENT_SECRET, "DRIVE_CLIENT_SECRET");
  required(env.DRIVE_REDIRECT_URI, "DRIVE_REDIRECT_URI");
  encryptionKey();
}

function encryptionKey(): Buffer {
  const value = required(env.DRIVE_TOKEN_ENCRYPTION_KEY, "DRIVE_TOKEN_ENCRYPTION_KEY");
  const key = /^[a-f\d]{64}$/i.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
  if (key.length !== 32) throw new Error("DRIVE_TOKEN_ENCRYPTION_KEY debe codificar 32 bytes");
  return key;
}

function encryptRefreshToken(token: string): Pick<DriveConnectionRow, "refresh_token_ciphertext" | "refresh_token_iv" | "refresh_token_tag"> {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return {
    refresh_token_ciphertext: ciphertext.toString("base64"),
    refresh_token_iv: iv.toString("base64"),
    refresh_token_tag: cipher.getAuthTag().toString("base64"),
  };
}

function decryptRefreshToken(connection: DriveConnectionRow): string {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(connection.refresh_token_iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(connection.refresh_token_tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(connection.refresh_token_ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function hashState(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const error = body as { error?: { message?: string } | string; error_description?: string };
    const message = typeof error.error === "object" ? error.error?.message : error.error_description;
    if (message) return message.slice(0, GOOGLE_ERROR_LIMIT);
  }
  return fallback;
}

async function parseJson<T>(response: Response, fallback: string): Promise<T> {
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw new Error(errorMessage(body, `${fallback} (${response.status})`));
  return body as T;
}

export async function createDriveOAuthState(workspaceId: string, userId: string): Promise<string> {
  ensureDriveConfigured();
  const state = randomBytes(32).toString("base64url");
  const { error } = await supabaseAdmin.from("drive_oauth_states").insert({
    state_hash: hashState(state),
    workspace_id: workspaceId,
    user_id: userId,
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  if (error) throw new Error(`No se pudo iniciar la conexión de Drive: ${error.message}`);
  return state;
}

export function driveAuthorizationUrl(state: string): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", required(env.DRIVE_CLIENT_ID, "DRIVE_CLIENT_ID"));
  url.searchParams.set("redirect_uri", required(env.DRIVE_REDIRECT_URI, "DRIVE_REDIRECT_URI"));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", DRIVE_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", state);
  return url.toString();
}

export async function consumeDriveOAuthState(state: string): Promise<DriveOAuthStateRow | null> {
  const { data, error } = await supabaseAdmin
    .from("drive_oauth_states")
    .delete()
    .eq("state_hash", hashState(state))
    .gt("expires_at", new Date().toISOString())
    .select("workspace_id, user_id")
    .maybeSingle();
  if (error) throw new Error(`No se pudo validar el retorno de Drive: ${error.message}`);
  return (data as DriveOAuthStateRow | null) ?? null;
}

async function exchangeCode(code: string): Promise<DriveTokenResponse> {
  const body = new URLSearchParams({
    code,
    client_id: required(env.DRIVE_CLIENT_ID, "DRIVE_CLIENT_ID"),
    client_secret: required(env.DRIVE_CLIENT_SECRET, "DRIVE_CLIENT_SECRET"),
    redirect_uri: required(env.DRIVE_REDIRECT_URI, "DRIVE_REDIRECT_URI"),
    grant_type: "authorization_code",
  });
  return parseJson<DriveTokenResponse>(
    await fetch(TOKEN_API, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(30_000),
    }),
    "Google no aceptó la autorización",
  );
}

async function refreshAccessToken(connection: DriveConnectionRow): Promise<string> {
  const body = new URLSearchParams({
    client_id: required(env.DRIVE_CLIENT_ID, "DRIVE_CLIENT_ID"),
    client_secret: required(env.DRIVE_CLIENT_SECRET, "DRIVE_CLIENT_SECRET"),
    refresh_token: decryptRefreshToken(connection),
    grant_type: "refresh_token",
  });
  const result = await parseJson<DriveTokenResponse>(
    await fetch(TOKEN_API, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(30_000),
    }),
    "No se pudo renovar la sesión de Google Drive",
  );
  if (!result.access_token) throw new Error("Google no devolvió un token de acceso a Drive");
  return result.access_token;
}

async function driveRequest<T>(accessToken: string, url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  const response = await fetch(url, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(60_000) });
  return parseJson<T>(response, "Google Drive rechazó la solicitud");
}

function escapeDriveQuery(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

async function getWorkspaceFolder(accessToken: string, workspaceId: string, name: string): Promise<DriveFile> {
  const query = `appProperties has { key='memento_workspace_id' and value='${escapeDriveQuery(workspaceId)}' } and mimeType='${FOLDER_MIME}' and trashed=false`;
  const search = new URL(`${DRIVE_API}/files`);
  search.searchParams.set("q", query);
  search.searchParams.set("pageSize", "1");
  search.searchParams.set("fields", "files(id,name,webViewLink)");
  const existing = await driveRequest<{ files?: DriveFile[] }>(accessToken, search.toString());
  if (existing.files?.[0]) return existing.files[0];

  return driveRequest<DriveFile>(accessToken, `${DRIVE_API}/files?fields=id,name,webViewLink`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: name.trim().slice(0, 120) || "Memento",
      mimeType: FOLDER_MIME,
      appProperties: { memento_workspace_id: workspaceId, memento_app: "memento" },
    }),
  });
}

export async function completeDriveOAuth(code: string, state: DriveOAuthStateRow, workspaceName: string): Promise<void> {
  ensureDriveConfigured();
  const token = await exchangeCode(code);
  if (!token.access_token) throw new Error("Google no devolvió un token de acceso a Drive");

  const existingResult = await supabaseAdmin
    .from("drive_connections")
    .select("refresh_token_ciphertext, refresh_token_iv, refresh_token_tag")
    .eq("workspace_id", state.workspace_id)
    .maybeSingle();
  if (existingResult.error) throw new Error(`No se pudo leer la conexión previa de Drive: ${existingResult.error.message}`);
  const previous = existingResult.data as Pick<DriveConnectionRow, "refresh_token_ciphertext" | "refresh_token_iv" | "refresh_token_tag"> | null;
  const refreshToken = token.refresh_token ? encryptRefreshToken(token.refresh_token) : previous;
  if (!refreshToken) throw new Error("Google no entregó permiso de acceso persistente a Drive; vuelve a autorizar la conexión");

  const [folder, account] = await Promise.all([
    getWorkspaceFolder(token.access_token, state.workspace_id, workspaceName),
    driveRequest<{ email?: string }>(token.access_token, "https://www.googleapis.com/oauth2/v2/userinfo"),
  ]);
  const { error } = await supabaseAdmin.from("drive_connections").upsert(
    {
      workspace_id: state.workspace_id,
      owner_id: state.user_id,
      account_email: account.email ?? null,
      folder_id: folder.id,
      folder_url: folder.webViewLink ?? `https://drive.google.com/drive/folders/${folder.id}`,
      ...refreshToken,
    },
    { onConflict: "workspace_id" },
  );
  if (error) throw new Error(`No se pudo guardar la conexión de Drive: ${error.message}`);
}

export async function getDriveConnection(workspaceId: string): Promise<Pick<DriveConnectionRow, "account_email" | "folder_id" | "folder_url"> | null> {
  const { data, error } = await supabaseAdmin
    .from("drive_connections")
    .select("account_email, folder_id, folder_url")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw new Error(`No se pudo consultar la conexión de Drive: ${error.message}`);
  return (data as Pick<DriveConnectionRow, "account_email" | "folder_id" | "folder_url"> | null) ?? null;
}

async function getConnection(workspaceId: string): Promise<DriveConnectionRow | null> {
  const { data, error } = await supabaseAdmin
    .from("drive_connections")
    .select("workspace_id, owner_id, account_email, folder_id, folder_url, refresh_token_ciphertext, refresh_token_iv, refresh_token_tag")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw new Error(`No se pudo leer la conexión de Drive: ${error.message}`);
  return (data as DriveConnectionRow | null) ?? null;
}

export async function driveConnectionExists(workspaceId: string): Promise<boolean> {
  return (await getConnection(workspaceId)) !== null;
}

function safeDriveName(name: string): string {
  return name.replace(/[\\/\u0000-\u001f]/g, "_").trim().slice(0, 180) || "recuerdo";
}

async function findBackupFile(
  accessToken: string,
  workspaceId: string,
  resourceKind: "asset" | "deliverable",
  resourceId: string,
): Promise<DriveFile | null> {
  const query = `appProperties has { key='memento_resource_id' and value='${escapeDriveQuery(resourceId)}' } and appProperties has { key='memento_workspace_id' and value='${escapeDriveQuery(workspaceId)}' } and appProperties has { key='memento_resource_kind' and value='${resourceKind}' } and trashed=false`;
  const url = new URL(`${DRIVE_API}/files`);
  url.searchParams.set("q", query);
  url.searchParams.set("pageSize", "1");
  url.searchParams.set("fields", "files(id,name,mimeType,size,webViewLink)");
  const result = await driveRequest<{ files?: DriveFile[] }>(accessToken, url.toString());
  return result.files?.[0] ?? null;
}

async function uploadFile(
  accessToken: string,
  connection: DriveConnectionRow,
  input: { workspaceId: string; resourceKind: "asset" | "deliverable"; resourceId: string; name: string; mimeType: string; bytes: Buffer },
): Promise<DriveFile> {
  const existing = await findBackupFile(accessToken, input.workspaceId, input.resourceKind, input.resourceId);
  if (existing) {
    const size = Number(existing.size ?? 0);
    if (size !== input.bytes.length) throw new Error("La copia que ya existe en Drive no coincide en tamaño");
    if (existing.mimeType !== input.mimeType) throw new Error("La copia que ya existe en Drive tiene otro tipo de archivo");
    return existing;
  }

  const metadata = {
    name: safeDriveName(input.name),
    mimeType: input.mimeType,
    parents: [connection.folder_id],
    appProperties: {
      memento_workspace_id: input.workspaceId,
      memento_resource_kind: input.resourceKind,
      memento_resource_id: input.resourceId,
    },
  };
  const initiated = await fetch(`${DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=id`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": input.mimeType,
      "X-Upload-Content-Length": String(input.bytes.length),
    },
    body: JSON.stringify(metadata),
    signal: AbortSignal.timeout(60_000),
  });
  if (!initiated.ok) {
    const body = await initiated.json().catch(() => null);
    throw new Error(errorMessage(body, `No se pudo iniciar la copia en Drive (${initiated.status})`));
  }
  const uploadUrl = initiated.headers.get("location");
  if (!uploadUrl) throw new Error("Google Drive no devolvió la URL de carga reanudable");

  const uploaded = await fetch(uploadUrl, {
    method: "PUT",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": input.mimeType },
    body: new Uint8Array(input.bytes),
    signal: AbortSignal.timeout(10 * 60_000),
  });
  const uploadedFile = await parseJson<DriveFile>(uploaded, "No se pudo cargar el archivo a Drive");
  if (!uploadedFile.id) throw new Error("Google Drive no devolvió el ID del archivo cargado");

  const verified = await driveRequest<DriveFile>(
    accessToken,
    `${DRIVE_API}/files/${encodeURIComponent(uploadedFile.id)}?fields=id,name,mimeType,size,webViewLink`,
  );
  if (Number(verified.size ?? 0) !== input.bytes.length || verified.mimeType !== input.mimeType) {
    throw new Error("La copia de Drive no pasó la verificación de tamaño y tipo de archivo");
  }
  return verified;
}

async function markBackup(
  table: "assets" | "deliverables",
  workspaceId: string,
  id: string,
  file: DriveFile,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from(table)
    .update({
      drive_file_id: file.id,
      drive_backup_status: "succeeded",
      drive_backup_error: null,
      drive_backed_up_at: new Date().toISOString(),
    })
    .eq("workspace_id", workspaceId)
    .eq("id", id);
  if (error) throw new Error(`No se pudo registrar la copia verificada de Drive: ${error.message}`);
}

async function markBackupFailed(table: "assets" | "deliverables", workspaceId: string, id: string, message: string): Promise<void> {
  await supabaseAdmin
    .from(table)
    .update({ drive_backup_status: "failed", drive_backup_error: message.slice(0, 500) })
    .eq("workspace_id", workspaceId)
    .eq("id", id);
}

async function backupRow(
  connection: DriveConnectionRow,
  accessToken: string,
  row: { id: string; workspace_id: string; original_name?: string | null; kind?: string; context_note?: string | null; mime_type: string | null; size_bytes: number | null; r2_key: string | null; drive_file_id?: string | null; drive_backup_status?: string },
  resourceKind: "asset" | "deliverable",
): Promise<void> {
  const table = resourceKind === "asset" ? "assets" : "deliverables";
  if (row.drive_file_id || (!row.r2_key && !(resourceKind === "asset" && row.kind === "note" && row.context_note))) return;
  await supabaseAdmin
    .from(table)
    .update({ drive_backup_status: "pending", drive_backup_error: null })
    .eq("workspace_id", row.workspace_id)
    .eq("id", row.id);
  try {
    const bytes = row.r2_key ? await getObjectBytes(row.r2_key) : Buffer.from(row.context_note ?? "", "utf8");
    const file = await uploadFile(accessToken, connection, {
      workspaceId: row.workspace_id,
      resourceKind,
      resourceId: row.id,
      name: row.original_name ?? `${row.kind ?? resourceKind}-${row.id}${row.kind === "note" ? ".txt" : ""}`,
      mimeType: row.kind === "note" ? "text/plain" : row.mime_type ?? "application/octet-stream",
      bytes,
    });
    await markBackup(table, row.workspace_id, row.id, file);
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo respaldar el archivo en Drive";
    await markBackupFailed(table, row.workspace_id, row.id, message);
    throw error;
  }
}

export async function backupWorkspaceToDrive(workspaceId: string, assetId?: string): Promise<{ backedUp: number }> {
  ensureDriveConfigured();
  const connection = await getConnection(workspaceId);
  if (!connection) throw new Error("El propietario aún no conectó Google Drive para este espacio");
  const accessToken = await refreshAccessToken(connection);
  let backedUp = 0;

  let assetsQuery = supabaseAdmin
    .from("assets")
    .select("id, workspace_id, original_name, kind, context_note, mime_type, size_bytes, r2_key, drive_file_id, drive_backup_status")
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .in("status", ["uploaded", "ready"]);
  if (assetId) assetsQuery = assetsQuery.eq("id", assetId);
  const assets = await assetsQuery;
  if (assets.error) throw new Error(`No se pudieron leer los recuerdos para Drive: ${assets.error.message}`);

  for (const row of assets.data ?? []) {
    if ((row as { drive_file_id: string | null }).drive_file_id) continue;
    await backupRow(connection, accessToken, row as never, "asset");
    backedUp += 1;
  }

  if (!assetId) {
    const deliverables = await supabaseAdmin
      .from("deliverables")
      .select("id, workspace_id, kind, mime_type, size_bytes, r2_key, drive_file_id, drive_backup_status")
      .eq("workspace_id", workspaceId)
      .eq("status", "ready");
    if (deliverables.error) throw new Error(`No se pudieron leer los entregables para Drive: ${deliverables.error.message}`);
    for (const row of deliverables.data ?? []) {
      if ((row as { drive_file_id: string | null }).drive_file_id) continue;
      await backupRow(connection, accessToken, row as never, "deliverable");
      backedUp += 1;
    }
  }

  return { backedUp };
}

export async function removeDriveConnection(workspaceId: string): Promise<void> {
  const { error } = await supabaseAdmin.from("drive_connections").delete().eq("workspace_id", workspaceId);
  if (error) throw new Error(`No se pudo desconectar Drive: ${error.message}`);
}

export async function getWorkspaceName(workspaceId: string): Promise<string> {
  const { data, error } = await supabaseAdmin.from("workspaces").select("name").eq("id", workspaceId).single();
  if (error) throw new Error(`No se pudo leer el nombre del espacio: ${error.message}`);
  return data.name as string;
}

export async function failDriveOAuthState(workspaceId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("drive_oauth_states")
    .delete()
    .eq("workspace_id", workspaceId);
  if (error) console.error("drive state cleanup failed", error.message);
}

export function workspaceDriveReturnUrl(workspaceId: string, status: "connected" | "error"): string {
  const url = new URL("/", env.APP_URL);
  url.searchParams.set("drive", status);
  url.searchParams.set("workspaceId", workspaceId);
  return url.toString();
}
