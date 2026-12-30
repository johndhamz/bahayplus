import {
  ALLOWED_FILE_TYPES,
  FileIdInput,
  MAX_FILE_BYTES,
  PrepareUploadInput,
  RegisterFileInput,
  sanitizeFileName,
  type FileEntityType,
} from "@bahayplus/validation/registry/files";
import { appError, err, ok, type Result } from "@bahayplus/types/result";
import { loadHouseholdAccess, mapDbError, parseInput, type ServiceContext } from "@bahayplus/modules/authorization";
import { detectFileType } from "../domain/signature";

export const HOUSEHOLD_BUCKET = "household-files";
const SIGNED_URL_SECONDS = 600;

const managePermission = (entity: FileEntityType) =>
  entity === "pet_health"
    ? "pet.health.manage"
    : entity === "bill" || entity === "bill_payment"
      ? "bills.manage"
      : "registry.manage";

const SHARED_ENTITIES: Partial<Record<FileEntityType, "service_requests" | "projects" | "work_orders">> = {
  service_request: "service_requests",
  project: "projects",
  work_order: "work_orders",
};

export type FileView = {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  purpose: string;
  createdAt: string;
  /** Short-lived signed URL; never a public URL. */
  url: string | null;
};

/** Authorizes an upload and returns the only object path the caller may write to. */
export async function prepareUpload(ctx: ServiceContext, input: unknown): Promise<Result<{ objectPath: string }>> {
  const parsed = parseInput(PrepareUploadInput, input);
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  if (SHARED_ENTITIES[v.entityType]) {
    // Shared records (requests, projects, work orders): the provider's team or an assigned worker may not be
    // household members. Visibility (RLS) proves access to read; Storage and `files` RLS enforce write access.
    const { data } = await ctx.db
      .from(SHARED_ENTITIES[v.entityType]!)
      .select("household_id")
      .eq("id", v.entityId)
      .maybeSingle();
    if (!data || data.household_id !== v.householdId) return err(appError.forbidden("You can't add files here."));
  } else {
    const access = await loadHouseholdAccess(ctx, v.householdId);
    if (!access.ok) return access;
    if (!access.value.permissions.has(managePermission(v.entityType)))
      return err(appError.forbidden("You can't add files here."));
  }
  const ext = ALLOWED_FILE_TYPES[v.contentType];
  return ok({ objectPath: `${v.householdId}/${v.entityType}/${v.entityId}/${crypto.randomUUID()}.${ext}` });
}

/**
 * Records an uploaded object after verifying it server-side: path ownership, real size, and the
 * file signature matching the declared type. Anything that fails is deleted from storage.
 */
export async function registerFile(ctx: ServiceContext, input: unknown): Promise<Result<{ fileId: string }>> {
  const parsed = parseInput(RegisterFileInput, input);
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  const prefix = `${v.householdId}/${v.entityType}/${v.entityId}/`;
  if (!v.objectPath.startsWith(prefix) || v.objectPath.slice(prefix.length).includes("/")) {
    return err(appError.validation([{ path: ["objectPath"], message: "Invalid upload location." }]));
  }
  const bucket = ctx.db.storage.from(HOUSEHOLD_BUCKET);
  const reject = async (message: string) => {
    await bucket.remove([v.objectPath]);
    return err(appError.validation([{ path: ["file"], message }], message));
  };

  const download = await bucket.download(v.objectPath);
  if (download.error || !download.data) return err(appError.notFound("The uploaded file was not found."));
  const blob = download.data;
  if (blob.size === 0 || blob.size > MAX_FILE_BYTES) return reject("Files must be between 1 byte and 10 MB.");
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const actual = detectFileType(head);
  if (!actual || actual !== v.contentType)
    return reject("The file's contents don't match its type. Upload a real JPG, PNG, WEBP, HEIC or PDF.");

  const { data, error } = await ctx.db
    .from("files")
    .insert({
      household_id: v.householdId,
      object_path: v.objectPath,
      entity_type: v.entityType,
      entity_id: v.entityId,
      purpose: v.purpose,
      file_name: sanitizeFileName(v.fileName),
      content_type: actual,
      size_bytes: blob.size,
    })
    .select("id")
    .single();
  if (error) {
    await bucket.remove([v.objectPath]);
    return err(mapDbError(error));
  }
  return ok({ fileId: data.id });
}

export async function listFiles(
  ctx: ServiceContext,
  entityType: FileEntityType,
  entityId: string,
): Promise<Result<FileView[]>> {
  const { data, error } = await ctx.db
    .from("files")
    .select("id, object_path, file_name, content_type, size_bytes, purpose, created_at")
    .eq("entity_type", entityType)
    .eq("entity_id", entityId)
    .order("created_at", { ascending: false });
  if (error) return err(mapDbError(error));
  const rows = data ?? [];
  const signed = rows.length
    ? await ctx.db.storage.from(HOUSEHOLD_BUCKET).createSignedUrls(
        rows.map((r) => r.object_path),
        SIGNED_URL_SECONDS,
      )
    : { data: [] as { path: string | null; signedUrl: string }[], error: null };
  const urls = new Map((signed.data ?? []).map((s) => [s.path, s.signedUrl]));
  return ok(
    rows.map((r) => ({
      id: r.id,
      fileName: r.file_name,
      contentType: r.content_type,
      sizeBytes: r.size_bytes,
      purpose: r.purpose,
      createdAt: r.created_at,
      url: urls.get(r.object_path) ?? null,
    })),
  );
}

export async function deleteFile(ctx: ServiceContext, input: unknown): Promise<Result<true>> {
  const parsed = parseInput(FileIdInput, input);
  if (!parsed.ok) return parsed;
  const { data, error } = await ctx.db.from("files").delete().eq("id", parsed.value.fileId).select("object_path");
  if (error) return err(mapDbError(error));
  if (!data || data.length === 0) return err(await explainRefusedDelete(ctx, parsed.value.fileId));
  await ctx.db.storage.from(HOUSEHOLD_BUCKET).remove([data[0]!.object_path]);
  return ok(true);
}

/**
 * Nothing was deleted: say why. The database refuses silently (row-level security), so a file the
 * user can see but may not delete would otherwise be reported as missing. A file they cannot see
 * stays "not found", so its existence is not revealed.
 */
async function explainRefusedDelete(ctx: ServiceContext, fileId: string) {
  const { data: file } = await ctx.db.from("files").select("entity_type, entity_id").eq("id", fileId).maybeSingle();
  if (!file) return appError.notFound("File not found.");
  if (file.entity_type === "work_order") {
    const { data: job } = await ctx.db.from("work_orders").select("status").eq("id", file.entity_id).maybeSingle();
    if (job && (job.status === "completed" || job.status === "cancelled")) {
      return appError.conflict(
        "This file is part of the record of a finished job and can't be deleted.",
        "evidence_locked",
      );
    }
  }
  return appError.forbidden("You don't have permission to delete this file.");
}
