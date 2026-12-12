# Memento backend

Espacio colaborativo para recuerdos. Deskathon 2026.

## Estructura

- `supabase/migrations`: PostgreSQL (Supabase), con RLS. Autoridad sobre usuarios, membresías, roles, invitaciones, archivos, jobs y entregables.
- `mongo/migrations`: MongoDB Atlas, con validación JSON Schema. Resultados flexibles de los agentes. No guarda permisos.

## Aplicar

PostgreSQL con la CLI de Supabase:

    supabase link --project-ref <ref>
    supabase db push

PostgreSQL sin la CLI, en orden:

    for f in supabase/migrations/*.sql; do psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f "$f"; done

MongoDB:

    npm install
    MONGODB_URI="mongodb+srv://..." MONGODB_DB=recuerdos npm run mongo:up
    npm run mongo:status
    npm run mongo:down

Cada migración de Mongo es repetible: si la colección existe, actualiza el validador en lugar de fallar.

Si falla la conexión a Atlas, ejecuta `npm run mongo:doctor`. Comprueba DNS,
TLS con validación de certificados y un `ping` de Mongo, sin cambiar datos ni
imprimir la URI, los servidores o las credenciales. Lee el mismo `.env` que las
migraciones y limita el diagnóstico a 30 segundos.

## Modelo de acceso

Los clientes (rol `authenticated`) solo pueden:

- Leer lo de los workspaces donde son miembros.
- Crear workspaces propios y editar nombre, descripción, tono y ajustes si son `owner`.
- Editar su perfil.
- Editar `context_note`, `captured_at` y `deleted_at` de sus propios archivos (o de cualquiera si son `owner` o `editor`).
- Cambiar el rol de otros miembros (solo `owner`) o salir de un workspace.

Todo lo demás pasa por la API con la clave `service_role`, que nunca va al navegador: crear archivos y entregables, URLs firmadas, jobs, estados, eventos y renders. La API debe comprobar la autorización antes de escribir, porque `service_role` se salta RLS.

Funciones disponibles por RPC para usuarios autenticados:

- `create_invitation(workspace, email, role, ttl_hours)`: devuelve el token en claro una sola vez. Solo se guarda su hash.
- `accept_invitation(token)`: devuelve el id del workspace.
- `revoke_invitation(invitation_id)`.

Funciones solo para `service_role`:

- `claim_next_job(worker, lock_seconds)`: toma el siguiente job con `for update skip locked` y recupera jobs trabados.
- `complete_job(job, ok, error)`: reintenta con espera creciente hasta `max_attempts`.

## Roles de workspace

`owner` > `editor` > `contributor` > `viewer`. El MVP puede usar solo `owner` y `contributor`. Hay un único `owner` por workspace (índice único parcial). Las invitaciones no pueden crear `owner`.

## Modalidades de aporte

`settings.mode` puede ser `open` o `live` (por defecto `open`). Los eventos `live` requieren `eventStartsAt` y `eventEndsAt` con zona horaria, y aceptan `maxPhotosPerMember` (por defecto 5, máximo 20). La API limita los aportes al horario, solo acepta fotos y aplica la cuota por usuario. Las carpetas `open` siguen aceptando fotos, video, audio y notas. La selección de cámara en el navegador guía la experiencia móvil, pero el servidor no puede verificar que una foto provenga de la cámara.

## Decisiones y diferencias con la propuesta

- Se añadió `job_events` (agente, estado, mensaje) para mostrar la línea de agentes en vivo por Realtime. `jobs`, `job_events` y `deliverables` se publican en `supabase_realtime`.
- `workspaces` incluye `max_assets` y `max_renders` como topes por workspace. Solo la API puede cambiarlos.
- `assets.size_bytes` tiene un tope de 500 MB.
- Los identificadores en Mongo son cadenas UUID que referencian a PostgreSQL. No hay claves foráneas entre bases.
- `media_analysis`, `story_plans`, `render_manifests` y `agent_runs` usan `version` y fecha de creación. `media_analysis` y `agent_runs` aceptan `expiresAt` con índice TTL para retención y borrado.
- `capturedAt.source` y `uncertainFields` registran la procedencia y la incertidumbre de lo que infiere la IA.
- Si se decide no usar MongoDB, estas cuatro colecciones pasan a tablas con `jsonb` conservando los mismos campos.

## Verificación hecha

- Las cinco migraciones SQL se aplicaron sobre PostgreSQL 16 con un entorno de prueba que simula `auth`, los roles de Supabase y la publicación Realtime.
- Pruebas de RLS con tres usuarios: aislamiento entre workspaces, invitaciones, roles, columnas protegidas, cola de jobs con reintentos y salida de miembros.
- Las migraciones de Mongo se probaron con una base simulada (crear, repetir, revertir). No se ejecutaron contra un MongoDB real.

## Pendiente de confirmar

- Probar contra un proyecto Supabase real: `auth.users`, el esquema `extensions` y la publicación `supabase_realtime` ya existen allí, pero no se probó en el servicio.
- Ejecutar las migraciones de Mongo contra Atlas.
- Definir con el equipo qué hace cada rol en el frontend.

## Estructura del servicio API

```
src/
  config/          variables de entorno validadas con zod
  modules/         auth, workspaces, invitations, assets, jobs, deliverables
  agents/          curator, narrator, designer, editor, reviewer
  orchestrator/    worker que consume jobs (claim_next_job / complete_job)
  integrations/    gemini, shotstack, storage, drive
  db/              clientes de PostgreSQL y MongoDB
  middleware/      autenticacion y manejo de errores
  lib/  types/
tests/
scripts/
```

Comandos: `npm install`, `cp .env.example .env`, `npm run dev`, `npm run typecheck`.

## API

Todas las rutas (salvo `/health`) piden `Authorization: Bearer <access_token de Supabase>`. Los errores responden `{ "error": codigo, "message": texto }`.

| Metodo y ruta | Rol | Descripcion |
| --- | --- | --- |
| GET, PATCH `/api/auth/me` | autenticado | Perfil propio |
| POST, GET `/api/workspaces` | autenticado | Crear y listar espacios |
| GET, PATCH, DELETE `/api/workspaces/:id` | miembro, owner, owner | Leer, editar y borrar un espacio |
| GET `/api/workspaces/:id/members` | owner | Miembros con su perfil |
| PATCH, DELETE `/api/workspaces/:id/members/:userId` | owner | Cambiar rol o quitar miembro |
| POST, GET `/api/workspaces/:id/invitations` | owner | Crear (devuelve el token una sola vez) y listar |
| POST `/api/invitations/accept` | autenticado | Aceptar con `{ token }` |
| DELETE `/api/invitations/:id` | owner | Revocar |
| POST `/api/workspaces/:id/assets/uploads` | contributor o mas | Registra el archivo y devuelve la URL firmada de subida |
| POST `/api/workspaces/:id/assets/:assetId/confirm` | quien subio, owner, editor | Confirma que el objeto existe en R2 |
| POST `/api/workspaces/:id/assets/notes` | contributor o mas | Nota de texto |
| GET `/api/workspaces/:id/assets` | owner, editor, contributor | Listar con URLs firmadas (contributor ve solo sus aportes) |
| PATCH, DELETE `/api/workspaces/:id/assets/:assetId` | owner/editor o dueño del archivo | Editar contexto y fecha, quitar el recuerdo |
| POST `/api/workspaces/:id/jobs` | owner, editor | Inicia el pipeline (`stage`: analysis, storyboard o render) |
| GET `/api/workspaces/:id/jobs`, `/jobs/:jobId`, `/jobs/:jobId/events?after=` | owner, editor | Progreso y línea de tiempo de los agentes |
| GET, PATCH `/api/workspaces/:id/story-plan` | owner, editor | Historia propuesta y edición mientras es borrador |
| POST `/api/workspaces/:id/story-plan/approve` | owner | Aprueba y lanza el render |
| GET `/api/workspaces/:id/deliverables` | miembro | Entregables con URL firmada |
| GET `/api/workspaces/:id/deliverables/:deliverableId` | miembro | Entregable, datos de Timeline y medios enlazados |
| GET, DELETE `/api/workspaces/:id/drive` | owner | Estado y desconexión de Drive |
| POST `/api/workspaces/:id/drive/connect` | owner | Iniciar OAuth |
| POST `/api/workspaces/:id/drive/backup` | owner | Programar o reintentar respaldo |
| GET `/api/drive/oauth/callback` | callback OAuth validado por state de un solo uso | Completa conexión y encola respaldo inicial |

## Pipeline

`analysis` (Curator) -> `storyboard` (Narrator, Designer, Reviewer) -> aprobación explícita del owner -> `render` (Editor con Shotstack) -> `delivery` (guarda MP4, Timeline JSON y collage SVG en R2) -> respaldo opcional en Drive.
Cada etapa es un job en `jobs`; un worker los toma con `claim_next_job`. El pipeline se detiene tras `storyboard` para revisión. No hay aprobación automática.

Variables de `settings` del espacio incluyen `mode`, horario/límite de evento, `showDates`, `showLocations`, `orientation` (`vertical`, `horizontal`, `square`) y `maxDurationSeconds` (10 a 300, por defecto 60).

La migración `supabase/migrations/20261211000000_drive_backup.sql` añade seguimiento de respaldos, las tablas privadas de OAuth de Drive, permisos RLS y el stage interno `drive_backup`. Para habilitar OAuth, configura `DRIVE_CLIENT_ID`, `DRIVE_CLIENT_SECRET`, `DRIVE_REDIRECT_URI` y `DRIVE_TOKEN_ENCRYPTION_KEY` en el entorno del servidor. La última debe codificar una llave AES-256 de 32 bytes. El token de refresco se cifra antes de persistirlo.

## Ejecucion

```
npm install
cp .env.example .env
npm run dev
npm run worker
npm test
```

Con `WORKER_IN_PROCESS=true` la API procesa los jobs en el mismo proceso y no hace falta `npm run worker`.

## Memento en Deska

La carpeta `deska/` contiene dos paneles de la comunidad de Deska (SDK 8). Se instalan cargando la carpeta, sin pasar por el Marketplace.

- `deska/memento-panel`: muestra Memento (https://memento.myuspot.org/) dentro de Deska, con la sesión guardada en el panel (`signedInEmbeds`). Incluye botones para recargar y abrir en el navegador.
- `deska/memento-agentes`: tablero local de recuerdos que otros agentes de Deska pueden alimentar con las acciones `add_photo`, `add_anecdote`, `set_title` y `read_memories`. Permite guardar un collage PNG. Por las reglas de Deska, un panel con acciones de agente no se conecta a sitios externos, así que este tablero vive dentro de Deska y no envía datos al backend de Memento.

### Instalar

1. Abre Deska en el escritorio.
2. Ve a Marketplace, Tuyos, Mis paneles, Crear un panel.
3. Elige **Cargar una carpeta** y selecciona `deska/memento-panel`. Repite con `deska/memento-agentes`.
4. En Memento, inicia sesión dentro del panel.
5. En Memento Agentes, usa **Probar una acción** con `add_anecdote`. Después, en una tarea supervisada, pide a un agente: "Agrega esta foto y una anécdota al tablero de Memento Agentes y luego lee los recuerdos".

Para publicarlos en el Marketplace hacen falta capturas en `screenshots/` (de 1 a 5) y la revisión de Deska.
