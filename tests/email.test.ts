import { describe, expect, it } from "vitest";
import {
  buildInvitationEmail,
  buildStoryPlanReadyEmail,
  buildStoryReadyEmail,
  buildSupabaseAuthTemplate,
} from "../src/integrations/email/templates.js";

const APP_URL = "https://memento.myuspot.org";

describe("Memento transactional and Supabase email templates", () => {
  it("renders invitation email with official logo, HTML + plain text, and XSS escaping", () => {
    const email = buildInvitationEmail({
      workspaceName: 'Viaje <Oaxaca> & "Amigos"',
      inviterName: "Ana Pérez",
      role: "contributor",
      inviteUrl: "https://memento.myuspot.org/join?token=abc123456",
      expiresInHours: 168,
      appUrl: APP_URL,
    });

    expect(email.subject).toContain("Ana Pérez");
    expect(email.html).toContain("https://memento.myuspot.org/assets/brand/memento-mark.png");
    expect(email.html).toContain("Viaje &lt;Oaxaca&gt; &amp; &quot;Amigos&quot;");
    expect(email.html).toContain("Aceptar invitación");
    expect(email.html).toContain("https://memento.myuspot.org/join?token=abc123456");
    expect(email.text).toContain("https://memento.myuspot.org/join?token=abc123456");
    expect(email.text).toContain("Colaborador");
  });

  it("renders story plan review and story ready notifications cleanly", () => {
    const planEmail = buildStoryPlanReadyEmail({
      workspaceName: "Graduación 2026",
      storyTitle: "Una noche para recordar",
      momentCount: 6,
      workspaceUrl: "https://memento.myuspot.org/?workspaceId=123&tab=curation",
      appUrl: APP_URL,
    });
    expect(planEmail.html).toContain("Revisar propuesta");
    expect(planEmail.html).toContain("6");
    expect(planEmail.text).toContain("tab=curation");

    const readyEmail = buildStoryReadyEmail({
      workspaceName: "Graduación 2026",
      storyTitle: "Una noche para recordar",
      momentCount: 6,
      hasVideo: true,
      hasCollage: true,
      hasCover: true,
      workspaceUrl: "https://memento.myuspot.org/?workspaceId=123&tab=outputs",
      appUrl: APP_URL,
    });
    expect(readyEmail.html).toContain("Abrir historia final");
    expect(readyEmail.html).toContain("Video MP4");
    expect(readyEmail.html).toContain("Póster editorial");
    expect(readyEmail.html).toContain("Portada de álbum LP");
    expect(readyEmail.text).toContain("tab=outputs");
  });

  it("generates all Supabase Auth templates preserving Go confirmation variables", () => {
    for (const kind of ["confirm_signup", "magic_link", "reset_password", "change_email"] as const) {
      const tpl = buildSupabaseAuthTemplate(kind, APP_URL);
      expect(tpl.subject.length).toBeGreaterThan(8);
      expect(tpl.html).toContain("{{ .ConfirmationURL }}");
      expect(tpl.html).toContain("https://memento.myuspot.org/assets/brand/memento-mark.png");
      expect(tpl.html).toContain("#E01A4F");
    }
  });
});
