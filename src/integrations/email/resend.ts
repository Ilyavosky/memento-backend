import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import {
  buildInvitationEmail,
  buildStoryPlanReadyEmail,
  buildStoryReadyEmail,
  type InvitationEmailParams,
  type StoryPlanReadyEmailParams,
  type StoryReadyEmailParams,
} from "./templates.js";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const EMAIL_TIMEOUT_MS = 15_000;

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  category: "invitation" | "story_plan_ready" | "story_ready" | "auth";
  idempotencyKey?: string;
}

export interface SendEmailResult {
  sent: boolean;
  id?: string;
  skipped?: boolean;
  error?: string;
}

export function isEmailConfigured(): boolean {
  return Boolean(env.RESEND_API_KEY?.trim());
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return { sent: false, skipped: true };
  }

  const recipients = (Array.isArray(input.to) ? input.to : [input.to])
    .map((addr) => addr.trim())
    .filter(Boolean);
  if (recipients.length === 0) {
    return { sent: false, skipped: true };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
  if (input.idempotencyKey) {
    headers["Idempotency-Key"] = input.idempotencyKey;
  }

  const payload = {
    from: env.RESEND_FROM,
    to: recipients,
    subject: input.subject,
    html: input.html,
    text: input.text,
    ...(env.RESEND_REPLY_TO ? { reply_to: env.RESEND_REPLY_TO } : {}),
    headers: {
      "X-Entity-Ref-ID": input.idempotencyKey ?? randomUUID(),
    },
    tags: [{ name: "category", value: input.category }],
  };

  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("resend email failed", response.status, detail.slice(0, 300));
      return { sent: false, error: `resend_${response.status}` };
    }

    const body = (await response.json().catch(() => ({}))) as { id?: string };
    return { sent: true, id: body.id };
  } catch (err) {
    console.error("resend email error", err instanceof Error ? err.message : err);
    return { sent: false, error: "resend_network_error" };
  }
}

export async function sendWorkspaceInvitationEmail(
  to: string,
  params: Omit<InvitationEmailParams, "appUrl">,
): Promise<SendEmailResult> {
  const rendered = buildInvitationEmail({ ...params, appUrl: env.APP_URL });
  return sendEmail({
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    category: "invitation",
  });
}

export async function sendStoryPlanReadyEmail(
  to: string,
  params: Omit<StoryPlanReadyEmailParams, "appUrl">,
  idempotencyKey?: string,
): Promise<SendEmailResult> {
  const rendered = buildStoryPlanReadyEmail({ ...params, appUrl: env.APP_URL });
  return sendEmail({
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    category: "story_plan_ready",
    idempotencyKey,
  });
}

export async function sendStoryReadyEmail(
  to: string,
  params: Omit<StoryReadyEmailParams, "appUrl">,
  idempotencyKey?: string,
): Promise<SendEmailResult> {
  const rendered = buildStoryReadyEmail({ ...params, appUrl: env.APP_URL });
  return sendEmail({
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    category: "story_ready",
    idempotencyKey,
  });
}
