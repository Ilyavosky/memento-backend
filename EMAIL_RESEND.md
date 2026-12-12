# Configuración de correos con Resend y entregabilidad (Bandeja Principal)

Memento envía dos tipos de correos transaccionales usando **Resend** y la identidad visual oficial (paleta cálida `#FAF7F4`, `#0C090D`, `#E01A4F`, `#F9C22E`, `#53B3CB` y logotipo oficial):

1. **Correos del backend (Resend REST API):**
   - **Invitaciones por correo:** al crear una invitación con email desde un Memento (`POST /api/workspaces/:id/invitations`).
   - **Propuesta lista para revisar:** notifica únicamente al `owner` cuando la IA termina el guion/storyboard.
   - **Historia final lista:** notifica a los miembros del Memento cuando el video, póster, portada y experiencia web terminan de generarse.
2. **Correos de autenticación (Supabase Auth vía Resend SMTP):**
   - Verificación de cuenta (*Confirm signup*), enlace mágico (*Magic link*), restablecimiento de contraseña (*Reset password*) y cambio de correo (*Change email*).

---

## 1. Verificar tu dominio en Resend (clave para no caer en Spam)

Para que Gmail, Outlook y Apple Mail entreguen en **Bandeja Principal** (y nunca en Spam ni Promociones), el dominio remitente debe estar autenticado con **SPF, DKIM y DMARC**:

1. En **Resend Dashboard → Domains → Add Domain**, agrega `memento.myuspot.org` (o `myuspot.org`; usar un subdominio dedicado como `memento.myuspot.org` o `mail.memento.myuspot.org` protege la reputación del dominio raíz).
2. Resend te dará registros DNS (en tu proveedor DNS, ej. Squarespace Domains):
   - **DKIM** (`TXT` `resend._domainkey...`) → **obligatorio**.
   - **SPF** (`MX` y `TXT` `send...`) → **obligatorio**.
3. Agrega también un registro **DMARC** en tu DNS (si aún no existe):
   - **Host/Name:** `_dmarc` *(o `_dmarc.memento` si verificaste `memento.myuspot.org`)*
   - **Type:** `TXT`
   - **Value:** `v=DMARC1; p=none; adkim=r; aspf=r;`
   *(Una vez que confirmes que los envíos pasan SPF y DKIM en Resend, puedes endurecerlo a `p=quarantine`.)*
4. Haz clic en **Verify DNS Records** en Resend hasta que aparezca **Verified**.

---

## 2. Configurar variables en la EC2 (`~/memento/.env.production`)

Agrega estas líneas a `~/memento/.env.production` (y cópialo al release activo):

```dotenv
RESEND_API_KEY=re_TU_API_KEY_AQUI
RESEND_FROM=Memento <hola@memento.myuspot.org>
RESEND_REPLY_TO=hola@memento.myuspot.org
```

> El dominio después de `@` en `RESEND_FROM` **debe coincidir exactamente** con el dominio que verificaste en Resend.

---

## 3. Conectar Supabase Auth con Resend SMTP (verificación de correos)

Para que los correos de verificación de cuenta y acceso también salgan desde Resend con tu dominio y estética de Memento:

1. Ve a **Supabase Dashboard → Project Settings → Authentication → SMTP Settings**.
2. Activa **Enable Custom SMTP** y rellena:
   - **Sender email:** `hola@memento.myuspot.org`
   - **Sender name:** `Memento`
   - **Host:** `smtp.resend.com`
   - **Port number:** `465`
   - **Username:** `resend`
   - **Password:** tu `RESEND_API_KEY` (`re_...`)
   - **Minimum interval per user:** `60`
3. Guarda cambios.

---

## 4. Pegar las plantillas HTML de Memento en Supabase Auth

Ve a **Supabase Dashboard → Authentication → Email Templates** y pega cada archivo generado en `supabase/email-templates/`:

| Plantilla en Supabase | Asunto recomendado | Archivo HTML |
|---|---|---|
| **Confirm signup** | `Confirma tu correo en Memento` | `supabase/email-templates/confirm-signup.html` |
| **Magic Link** | `Tu enlace de acceso a Memento` | `supabase/email-templates/magic-link.html` |
| **Reset Password** | `Restablece tu contraseña de Memento` | `supabase/email-templates/reset-password.html` |
| **Change Email Address** | `Confirma tu nuevo correo en Memento` | `supabase/email-templates/change-email.html` |

---

## 5. Buenas prácticas ya aplicadas en el código para Bandeja Principal

- **Multipart `HTML + text/plain`:** todos los correos enviados por el backend incluyen versión de texto plano limpia además del HTML.
- **Tono estrictamente transaccional:** asuntos naturales en español, sin mayúsculas abusivas, sin signos de exclamación múltiples ni palabras promocionales que envíen el correo a *Promociones* o *Spam*.
- **Alto ratio texto/imagen:** una sola imagen liviana (el logotipo oficial `memento-mark.png` con `width`, `height` y `alt`), sin píxeles de rastreo ni acortadores de URL.
- **Compatibilidad universal:** maquetación basada en tablas con estilos en línea, botón seguro para Outlook/Gmail/Apple Mail y enlace de respaldo visible.
- **Cabecera `X-Entity-Ref-ID`:** evita que Gmail colapse o recorte avisos distintos en un mismo hilo.
