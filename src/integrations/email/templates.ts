export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const ROLE_LABELS: Record<string, string> = {
  owner: "Propietario",
  editor: "Editor",
  contributor: "Colaborador",
  viewer: "Invitado",
};

const ROLE_DESCRIPTIONS: Record<string, string> = {
  editor: "Podrás subir recuerdos, agregar contexto y colaborar en la edición del espacio.",
  contributor: "Podrás subir fotos, videos, audios y notas para construir la historia en grupo.",
  viewer: "Podrás ver los recuerdos compartidos y disfrutar la historia final cuando esté lista.",
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalizeAppUrl(appUrl: string): string {
  return appUrl.replace(/\/+$/, "");
}

function brandLogoUrl(appUrl: string): string {
  return `${normalizeAppUrl(appUrl)}/assets/brand/memento-mark.png`;
}

interface LayoutOptions {
  appUrl: string;
  preheader: string;
  kicker: string;
  heading: string;
  intro: string;
  detailsHtml?: string;
  ctaLabel: string;
  ctaUrl: string;
  secondaryNote?: string;
  footerReason: string;
}

function renderEmailLayout(options: LayoutOptions): string {
  const logoSrc = escapeHtml(brandLogoUrl(options.appUrl));
  const appHome = escapeHtml(normalizeAppUrl(options.appUrl));
  const preheaderPadding = "&zwnj;&nbsp;".repeat(28);

  return `<!doctype html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="x-ua-compatible" content="ie=edge" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <title>${escapeHtml(options.heading)} · Memento</title>
</head>
<body style="margin:0;padding:0;background-color:#FAF7F4;color:#0C090D;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#FAF7F4;">
    ${escapeHtml(options.preheader)}${preheaderPadding}
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FAF7F4;width:100%;">
    <tr>
      <td align="center" style="padding:32px 16px 40px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background-color:#FFFFFF;border:1px solid #EAE4DE;border-radius:16px;overflow:hidden;">
          <!-- Tricolor Memento accent bar -->
          <tr>
            <td style="padding:0;font-size:0;line-height:0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="46%" height="4" style="background-color:#E01A4F;height:4px;font-size:0;line-height:0;">&nbsp;</td>
                  <td width="27%" height="4" style="background-color:#F9C22E;height:4px;font-size:0;line-height:0;">&nbsp;</td>
                  <td width="27%" height="4" style="background-color:#53B3CB;height:4px;font-size:0;line-height:0;">&nbsp;</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Official Memento Brand Header -->
          <tr>
            <td style="padding:28px 32px 12px 32px;">
              <a href="${appHome}" style="text-decoration:none;color:#0C090D;display:inline-block;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="vertical-align:middle;padding-right:10px;">
                      <img src="${logoSrc}" alt="Memento" width="34" height="22" style="display:block;border:0;outline:none;text-decoration:none;width:34px;height:22px;" />
                    </td>
                    <td style="vertical-align:middle;font-size:20px;font-weight:700;letter-spacing:-0.4px;color:#0C090D;line-height:1;">
                      memento
                    </td>
                  </tr>
                </table>
              </a>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding:12px 32px 8px 32px;">
              <p style="margin:0 0 10px 0;font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#E01A4F;">
                ${escapeHtml(options.kicker)}
              </p>
              <h1 style="margin:0 0 14px 0;font-size:24px;line-height:1.28;font-weight:700;letter-spacing:-0.4px;color:#0C090D;">
                ${escapeHtml(options.heading)}
              </h1>
              <p style="margin:0 0 20px 0;font-size:15px;line-height:1.62;color:#363038;">
                ${escapeHtml(options.intro)}
              </p>
              ${options.detailsHtml ?? ""}
            </td>
          </tr>

          <!-- Primary CTA -->
          <tr>
            <td style="padding:8px 32px 24px 32px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" bgcolor="#E01A4F" style="border-radius:12px;background-color:#E01A4F;">
                    <a href="${escapeHtml(options.ctaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 24px;font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:12px;line-height:1.2;">
                      ${escapeHtml(options.ctaLabel)}
                    </a>
                  </td>
                </tr>
              </table>
              ${
                options.secondaryNote
                  ? `<p style="margin:16px 0 0 0;font-size:13px;line-height:1.55;color:#6E6770;">${escapeHtml(options.secondaryNote)}</p>`
                  : ""
              }
            </td>
          </tr>

          <!-- Fallback URL -->
          <tr>
            <td style="padding:18px 32px 26px 32px;border-top:1px solid #F0EAE4;background-color:#FCFBF9;">
              <p style="margin:0 0 8px 0;font-size:12px;line-height:1.5;color:#6E6770;">
                Si el botón no abre correctamente, copia y pega este enlace en tu navegador:
              </p>
              <p style="margin:0;font-size:12px;line-height:1.5;word-break:break-all;">
                <a href="${escapeHtml(options.ctaUrl)}" style="color:#0C090D;text-decoration:underline;">${escapeHtml(options.ctaUrl)}</a>
              </p>
            </td>
          </tr>
        </table>

        <!-- Transactional Footer -->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;">
          <tr>
            <td style="padding:18px 16px 0 16px;text-align:center;">
              <p style="margin:0 0 6px 0;font-size:12px;line-height:1.5;color:#7C747E;">
                ${escapeHtml(options.footerReason)}
              </p>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#9A929C;">
                Memento · Recuerdos compartidos, historias que permanecen · <a href="${appHome}" style="color:#7C747E;text-decoration:underline;">${escapeHtml(normalizeAppUrl(options.appUrl).replace(/^https?:\/\//, ""))}</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export interface InvitationEmailParams {
  workspaceName: string;
  inviterName: string;
  role: "editor" | "contributor" | "viewer";
  inviteUrl: string;
  expiresInHours: number;
  appUrl: string;
}

export function buildInvitationEmail(params: InvitationEmailParams): RenderedEmail {
  const roleLabel = ROLE_LABELS[params.role] ?? "Colaborador";
  const roleHelp = ROLE_DESCRIPTIONS[params.role] ?? ROLE_DESCRIPTIONS.contributor!;
  const days = Math.round(params.expiresInHours / 24);
  const validity =
    params.expiresInHours >= 48
      ? `Este enlace personal vence en ${days} días.`
      : `Este enlace personal vence en ${params.expiresInHours} horas.`;

  const subject = `${params.inviterName} te invitó a «${params.workspaceName}» en Memento`;
  const heading = `Te invitaron a «${params.workspaceName}»`;
  const intro = `${params.inviterName} te invitó a unirte como ${roleLabel.toLowerCase()} en este Memento compartido. ${roleHelp}`;

  const detailsHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;background-color:#FFF8F1;border:1px solid #F2E4D6;border-radius:12px;">
    <tr>
      <td style="padding:16px 18px;">
        <p style="margin:0 0 6px 0;font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:#7C747E;">Detalles de la invitación</p>
        <p style="margin:0 0 4px 0;font-size:14px;color:#0C090D;"><strong>Memento:</strong> ${escapeHtml(params.workspaceName)}</p>
        <p style="margin:0 0 4px 0;font-size:14px;color:#0C090D;"><strong>Tu rol:</strong> ${escapeHtml(roleLabel)}</p>
        <p style="margin:0;font-size:13px;color:#6E6770;">${escapeHtml(validity)}</p>
      </td>
    </tr>
  </table>`;

  const html = renderEmailLayout({
    appUrl: params.appUrl,
    preheader: `${params.inviterName} te invitó a compartir recuerdos en «${params.workspaceName}».`,
    kicker: "Invitación a un Memento",
    heading,
    intro,
    detailsHtml,
    ctaLabel: "Aceptar invitación",
    ctaUrl: params.inviteUrl,
    secondaryNote: "Si no esperabas esta invitación, puedes ignorar este mensaje sin realizar ninguna acción.",
    footerReason: `Recibiste este correo porque ${params.inviterName} generó una invitación para ti en Memento.`,
  });

  const text = [
    `Memento — Invitación a un espacio compartido`,
    ``,
    `${params.inviterName} te invitó a unirte a «${params.workspaceName}» como ${roleLabel}.`,
    roleHelp,
    validity,
    ``,
    `Aceptar invitación:`,
    params.inviteUrl,
    ``,
    `Si no esperabas este correo, puedes ignorarlo.`,
  ].join("\n");

  return { subject, html, text };
}

export interface StoryPlanReadyEmailParams {
  workspaceName: string;
  storyTitle: string;
  momentCount: number;
  workspaceUrl: string;
  appUrl: string;
}

export function buildStoryPlanReadyEmail(params: StoryPlanReadyEmailParams): RenderedEmail {
  const subject = `Tu propuesta para «${params.workspaceName}» está lista para revisar`;
  const heading = "La propuesta de tu historia está lista";
  const intro = `Organizamos los recuerdos de «${params.workspaceName}» en una propuesta de ${params.momentCount} ${params.momentCount === 1 ? "capítulo" : "capítulos"} titulada «${params.storyTitle}». Revísala, edita lo que necesites y apruébala antes de generar el video, póster y experiencia web.`;

  const detailsHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;background-color:#FFF8F1;border:1px solid #F2E4D6;border-radius:12px;">
    <tr>
      <td style="padding:16px 18px;">
        <p style="margin:0 0 6px 0;font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:#7C747E;">Resumen de la curaduría</p>
        <p style="margin:0 0 4px 0;font-size:14px;color:#0C090D;"><strong>Título sugerido:</strong> ${escapeHtml(params.storyTitle)}</p>
        <p style="margin:0;font-size:14px;color:#0C090D;"><strong>Capítulos propuestos:</strong> ${params.momentCount}</p>
      </td>
    </tr>
  </table>`;

  const html = renderEmailLayout({
    appUrl: params.appUrl,
    preheader: `Revisa y aprueba la propuesta de ${params.momentCount} capítulos para «${params.workspaceName}».`,
    kicker: "Revisión de propuesta",
    heading,
    intro,
    detailsHtml,
    ctaLabel: "Revisar propuesta",
    ctaUrl: params.workspaceUrl,
    secondaryNote: "Nada se genera ni se publica hasta que tú como propietario confirmes la versión final.",
    footerReason: `Recibiste esta notificación porque eres propietario del Memento «${params.workspaceName}».`,
  });

  const text = [
    `Memento — Propuesta lista para revisar`,
    ``,
    `La propuesta para «${params.workspaceName}» ya está lista.`,
    `Título sugerido: ${params.storyTitle}`,
    `Capítulos propuestos: ${params.momentCount}`,
    ``,
    `Revísala y apruébala en:`,
    params.workspaceUrl,
    ``,
    `Nada se genera hasta que confirmes la versión final.`,
  ].join("\n");

  return { subject, html, text };
}

export interface StoryReadyEmailParams {
  workspaceName: string;
  storyTitle: string;
  momentCount: number;
  hasVideo: boolean;
  hasCollage: boolean;
  hasCover: boolean;
  workspaceUrl: string;
  appUrl: string;
}

export function buildStoryReadyEmail(params: StoryReadyEmailParams): RenderedEmail {
  const deliverables: string[] = ["Experiencia web interactiva"];
  if (params.hasVideo) deliverables.push("Video MP4");
  if (params.hasCollage) deliverables.push("Póster editorial");
  if (params.hasCover) deliverables.push("Portada de álbum LP");

  const subject = `La historia de «${params.workspaceName}» ya está lista en Memento`;
  const heading = `«${params.storyTitle}» ya está disponible`;
  const intro = `Los entregables de «${params.workspaceName}» terminaron de generarse. Ya puedes recorrer la historia en pantalla completa, escuchar la banda sonora y descargar los archivos del grupo.`;

  const detailsHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;background-color:#FFF8F1;border:1px solid #F2E4D6;border-radius:12px;">
    <tr>
      <td style="padding:16px 18px;">
        <p style="margin:0 0 6px 0;font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:#7C747E;">Incluye</p>
        <p style="margin:0 0 4px 0;font-size:14px;color:#0C090D;">${escapeHtml(deliverables.join(" · "))}</p>
        <p style="margin:0;font-size:13px;color:#6E6770;">${params.momentCount} ${params.momentCount === 1 ? "capítulo curado" : "capítulos curados"} con los recuerdos del grupo.</p>
      </td>
    </tr>
  </table>`;

  const html = renderEmailLayout({
    appUrl: params.appUrl,
    preheader: `Ya puedes ver y descargar la historia final de «${params.workspaceName}».`,
    kicker: "Historia lista",
    heading,
    intro,
    detailsHtml,
    ctaLabel: "Abrir historia final",
    ctaUrl: params.workspaceUrl,
    footerReason: `Recibiste este aviso porque formas parte del Memento «${params.workspaceName}».`,
  });

  const text = [
    `Memento — Historia final lista`,
    ``,
    `«${params.storyTitle}» (${params.workspaceName}) ya está disponible.`,
    `Incluye: ${deliverables.join(", ")}.`,
    `Capítulos: ${params.momentCount}.`,
    ``,
    `Ábrela en:`,
    params.workspaceUrl,
  ].join("\n");

  return { subject, html, text };
}

export type SupabaseAuthTemplateKind = "confirm_signup" | "magic_link" | "reset_password" | "change_email";

export function buildSupabaseAuthTemplate(kind: SupabaseAuthTemplateKind, appUrl: string): { subject: string; html: string } {
  const configs: Record<
    SupabaseAuthTemplateKind,
    { subject: string; preheader: string; kicker: string; heading: string; intro: string; ctaLabel: string; note: string; reason: string }
  > = {
    confirm_signup: {
      subject: "Confirma tu correo en Memento",
      preheader: "Confirma tu dirección de correo para activar tu cuenta de Memento.",
      kicker: "Verificación de cuenta",
      heading: "Confirma tu dirección de correo",
      intro: "Gracias por crear tu cuenta en Memento. Haz clic en el botón para confirmar tu correo y empezar a reunir recuerdos con tu grupo.",
      ctaLabel: "Confirmar mi correo",
      note: "Si no creaste una cuenta en Memento, puedes ignorar este mensaje con tranquilidad.",
      reason: "Este es un correo de verificación solicitado al registrarte en Memento.",
    },
    magic_link: {
      subject: "Tu enlace de acceso a Memento",
      preheader: "Usa este enlace de un solo uso para iniciar sesión en Memento.",
      kicker: "Acceso seguro",
      heading: "Inicia sesión en Memento",
      intro: "Solicitaste un enlace de acceso rápido para entrar a tu cuenta. Este enlace es personal y expira automáticamente.",
      ctaLabel: "Entrar a Memento",
      note: "Si no solicitaste este acceso, ignora este correo; tu cuenta sigue protegida.",
      reason: "Recibiste este correo porque alguien solicitó un acceso a Memento con esta dirección.",
    },
    reset_password: {
      subject: "Restablece tu contraseña de Memento",
      preheader: "Elige una nueva contraseña para volver a entrar a tu cuenta de Memento.",
      kicker: "Seguridad de cuenta",
      heading: "Restablece tu contraseña",
      intro: "Recibimos una solicitud para cambiar la contraseña de tu cuenta en Memento. Usa el siguiente botón para definir una nueva.",
      ctaLabel: "Cambiar contraseña",
      note: "Si no solicitaste cambiar tu contraseña, ignora este mensaje; tu acceso actual no se modificará.",
      reason: "Recibiste este correo porque se solicitó un restablecimiento de contraseña en Memento.",
    },
    change_email: {
      subject: "Confirma tu nuevo correo en Memento",
      preheader: "Confirma el cambio de dirección de correo en tu cuenta de Memento.",
      kicker: "Cambio de correo",
      heading: "Confirma tu nueva dirección",
      intro: "Solicitaste actualizar el correo electrónico asociado a tu cuenta de Memento. Confirma el cambio con el botón de abajo.",
      ctaLabel: "Confirmar nuevo correo",
      note: "Si no solicitaste este cambio, ignora este mensaje y revisa el acceso a tu cuenta.",
      reason: "Recibiste este correo para confirmar un cambio de dirección en Memento.",
    },
  };

  const c = configs[kind];
  const html = renderEmailLayout({
    appUrl,
    preheader: c.preheader,
    kicker: c.kicker,
    heading: c.heading,
    intro: c.intro,
    ctaLabel: c.ctaLabel,
    ctaUrl: "{{ .ConfirmationURL }}",
    secondaryNote: c.note,
    footerReason: c.reason,
  });

  return { subject: c.subject, html };
}
