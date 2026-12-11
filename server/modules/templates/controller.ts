import { zodMessage } from "../zod-message";
import type { Request, Response } from "express";
import { z } from "zod";
import { logger } from "../../observability";
import {
  createTemplate, listTemplates, getTemplate,
  createOrEditDraftVersion, listVersions,
  returnToDraft, archiveVersion,
  previewVersion,
  NotFoundError, ValidationError, IllegalTemplateTransitionError,
} from "./service";
import { TemplateContentError, TemplateRenderError } from "./render";
import { TemplateLimitError, assertTemplateSlot, getTemplateLimit } from "./limits";
import { MESSAGE_CATEGORY, templateVersions } from "@shared/schema";
import { eq } from "drizzle-orm";
import { db } from "../../db";
import {
  prepareTemplateMedia, TemplateSendError, templateButtonsSchema,
  templateLayoutSchema, templateLayoutError, prepareCarouselMedia, layoutMetadata,
} from "../messaging/template-send";

function badRequest(res: Response, msg: string) {
  return res.status(400).json({ success: false, error: msg });
}
function parseId(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function handleServiceError(res: Response, error: unknown, fallbackMessage: string): Response {
  if (error instanceof NotFoundError) return res.status(404).json({ success: false, error: error.message });
  if (error instanceof ValidationError) return badRequest(res, error.message);
  if (error instanceof TemplateContentError) return badRequest(res, error.message);
  if (error instanceof TemplateRenderError) return badRequest(res, error.message);
  if (error instanceof IllegalTemplateTransitionError) return res.status(409).json({ success: false, error: error.message });
  if (error instanceof TemplateLimitError) return res.status(403).json({ success: false, code: error.code, error: error.message, used: error.used, max: error.max });
  logger.error("Templates", fallbackMessage, error as Error);
  return res.status(500).json({ success: false, error: fallbackMessage });
}

const createTemplateSchema = z.object({
  name: z.string().trim().min(1).max(150).regex(/^[a-zA-Z0-9_-]+$/, "Use letters, numbers, underscores, hyphens only"),
  category: z.enum(Object.values(MESSAGE_CATEGORY) as [string, ...string[]]),
}).strict();

export async function postTemplate(req: Request, res: Response) {
  const businessId = parseId(req.params.businessId);
  if (businessId === null) return badRequest(res, "Invalid businessId");
  const parsed = createTemplateSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, zodMessage(parsed.error));

  try {
    await assertTemplateSlot(businessId);
    const template = await createTemplate(businessId, req.user!.id, parsed.data);
    return res.status(201).json({ success: true, template });
  } catch (error) {
    return handleServiceError(res, error, "Failed to create template");
  }
}

export async function getTemplates(req: Request, res: Response) {
  const businessId = parseId(req.params.businessId);
  if (businessId === null) return badRequest(res, "Invalid businessId");
  const templates = await listTemplates(businessId);
  return res.json({ success: true, templates, limit: await getTemplateLimit(businessId) });
}

export async function getTemplateById(req: Request, res: Response) {
  const businessId = parseId(req.params.businessId);
  const templateId = parseId(req.params.templateId);
  if (businessId === null || templateId === null) return badRequest(res, "Invalid id");
  const template = await getTemplate(businessId, templateId);
  if (!template) return res.status(404).json({ success: false, error: "Template not found" });
  return res.json({ success: true, template });
}

const variableSchema = z.object({
  name: z.string().trim().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
  type: z.enum(["text", "number", "date"]),
  required: z.boolean(),
}).strict();

const draftVersionSchema = z.object({
  language: z.string().trim().min(2).max(10).optional(),
  title: z.string().trim().max(200).optional(),
  content: z.string().min(1).max(4096),
  variables: z.array(variableSchema).max(20),
  // A photo / video / PDF uploaded to NeuraTalk (never an outside link);
  // its type is read from the file itself, see prepareTemplateMedia.
  mediaType: z.string().trim().max(50).optional(),
  mediaUrl: z.string().trim().startsWith("/objects/").max(2000).optional(),
  // Up to 10 buttons (quick reply / website / call / copy code); NeuraTalk reviews them with the text.
  buttons: z.array(z.record(z.unknown())).max(10).optional(),
  header: z.string().trim().max(60).optional(),
  footer: z.string().trim().max(60).optional(),
  // Carousel of 2–10 cards / limited-time offer / location header (WhatsApp template types).
  ...templateLayoutSchema,
}).strict();

export async function putDraftVersion(req: Request, res: Response) {
  const businessId = parseId(req.params.businessId);
  const templateId = parseId(req.params.templateId);
  if (businessId === null || templateId === null) return badRequest(res, "Invalid id");
  const parsed = draftVersionSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, zodMessage(parsed.error));

  try {
    const input = { ...parsed.data };
    if (input.mediaUrl) {
      try {
        const media = await prepareTemplateMedia(req.user!.id, input.mediaUrl);
        input.mediaType = media.mediaType;
      } catch (error) {
        if ((error as Error)?.name === TemplateSendError.name) return res.status((error as InstanceType<typeof TemplateSendError>).status).json({ success: false, error: (error as Error).message });
        throw error;
      }
    } else {
      input.mediaType = undefined;
    }
    const { buttons, header, footer, carousel, offer, headerLocation, callPermission, ...draft } = input;
    let checkedButtons: z.infer<typeof templateButtonsSchema> | undefined;
    if (buttons !== undefined) {
      const parsedButtons = templateButtonsSchema.safeParse(buttons);
      if (!parsedButtons.success) return badRequest(res, parsedButtons.error.issues[0]?.message ?? "Check the buttons");
      checkedButtons = parsedButtons.data;
    }
    const template = await getTemplate(businessId, templateId) as { category: string };
    const layoutError = templateLayoutError({ ...draft, category: template.category, header, footer, buttons: checkedButtons, carousel, offer, headerLocation, callPermission });
    if (layoutError) return badRequest(res, layoutError);
    let preparedCarousel;
    try {
      preparedCarousel = carousel ? await prepareCarouselMedia(req.user!.id, carousel) : undefined;
    } catch (error) {
      if ((error as Error)?.name === TemplateSendError.name) return res.status((error as InstanceType<typeof TemplateSendError>).status).json({ success: false, error: (error as Error).message });
      throw error;
    }
    let version = await createOrEditDraftVersion(businessId, req.user!.id, templateId, draft);
    const layoutGiven = carousel !== undefined || offer !== undefined || headerLocation !== undefined || callPermission !== undefined;
    if (checkedButtons !== undefined || header !== undefined || footer !== undefined || layoutGiven) {
      const meta: Record<string, unknown> = { ...((version as { metadata?: Record<string, unknown> }).metadata ?? {}) };
      if (checkedButtons !== undefined) meta.buttons = checkedButtons;
      if (header !== undefined) meta.header = header || undefined;
      if (footer !== undefined) meta.footer = footer || undefined;
      if (layoutGiven) {
        // One layout per template: saving one replaces any other.
        delete meta.carousel; delete meta.offer; delete meta.headerLocation; delete meta.callPermission;
        Object.assign(meta, layoutMetadata({ carousel: preparedCarousel, offer, headerLocation, callPermission }));
      }
      const [updated] = await db.update(templateVersions)
        .set({ metadata: meta })
        .where(eq(templateVersions.id, (version as { id: number }).id)).returning();
      version = updated as typeof version;
    }
    return res.status(200).json({ success: true, version });
  } catch (error) {
    return handleServiceError(res, error, "Failed to save draft version");
  }
}

export async function getVersions(req: Request, res: Response) {
  const businessId = parseId(req.params.businessId);
  const templateId = parseId(req.params.templateId);
  if (businessId === null || templateId === null) return badRequest(res, "Invalid id");
  const language = typeof req.query.language === "string" ? req.query.language : undefined;

  try {
    const versions = await listVersions(businessId, templateId, language);
    return res.json({ success: true, versions });
  } catch (error) {
    return handleServiceError(res, error, "Failed to list versions");
  }
}

function versionAction(fn: (businessId: number, actorUserId: number, templateId: number, versionId: number) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    const businessId = parseId(req.params.businessId);
    const templateId = parseId(req.params.templateId);
    const versionId = parseId(req.params.versionId);
    if (businessId === null || templateId === null || versionId === null) return badRequest(res, "Invalid id");

    try {
      const version = await fn(businessId, req.user!.id, templateId, versionId);
      return res.json({ success: true, version });
    } catch (error) {
      return handleServiceError(res, error, "Failed to update version");
    }
  };
}

// Submit/approve/reject are NOT exposed here as routes (Phase 3, doc 28
// section 8) -- they are now reached exclusively through the Approval
// Center's generic routes (server/modules/approvals/routes.ts), which call
// back into service.ts's submitVersion/approveVersion/rejectVersion inside
// its own transaction. This avoids the same approval action being callable
// through two independent HTTP paths.
export const postReturnToDraft = versionAction(returnToDraft);
export const postArchiveVersion = versionAction(archiveVersion);

const previewSchema = z.object({ values: z.record(z.string(), z.unknown()).default({}) }).strict();

export async function postPreviewVersion(req: Request, res: Response) {
  const businessId = parseId(req.params.businessId);
  const templateId = parseId(req.params.templateId);
  const versionId = parseId(req.params.versionId);
  if (businessId === null || templateId === null || versionId === null) return badRequest(res, "Invalid id");
  const parsed = previewSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, zodMessage(parsed.error));

  try {
    const result = await previewVersion(businessId, templateId, versionId, parsed.data.values);
    return res.json({ success: true, ...result });
  } catch (error) {
    return handleServiceError(res, error, "Failed to render preview");
  }
}
