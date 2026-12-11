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
| GET `/api/workspaces/:id/members` | miembro | Miembros con su perfil |
| PATCH, DELETE `/api/workspaces/:id/members/:userId` | owner (DELETE tambien el propio usuario) | Cambiar rol o quitar |
| POST, GET `/api/workspaces/:id/invitations` | owner | Crear (devuelve el token una sola vez) y listar |
| POST `/api/invitations/accept` | autenticado | Aceptar con `{ token }` |
| DELETE `/api/invitations/:id` | owner | Revocar |
| POST `/api/workspaces/:id/assets/uploads` | contributor o mas | Registra el archivo y devuelve la URL firmada de subida |
| POST `/api/workspaces/:id/assets/:assetId/confirm` | quien subio, owner, editor | Confirma que el objeto existe en R2 |
| POST `/api/workspaces/:id/assets/notes` | contributor o mas | Nota de texto |
| GET, PATCH, DELETE `/api/workspaces/:id/assets` | miembro, contributor o mas | Listar con URLs firmadas, editar nota y fecha, borrar |
| POST `/api/workspaces/:id/jobs` | owner, editor | Inicia el pipeline (`stage`: analysis, storyboard o render) |
| GET `/api/workspaces/:id/jobs`, `/jobs/:jobId`, `/jobs/:jobId/events?after=`, `/jobs/events/feed?after=` | miembro | Progreso y linea de tiempo de los agentes |
| GET, PATCH `/api/workspaces/:id/story-plan` | miembro, owner o editor | Historia propuesta y su edicion mientras es borrador |
| POST `/api/workspaces/:id/story-plan/approve` | owner, editor | Aprueba y lanza el render |
| GET `/api/workspaces/:id/deliverables` | miembro | Entregables con URL firmada |

## Pipeline

`analysis` (Curator) -> `storyboard` (Narrator, Designer, Reviewer) -> `render` (Editor con Shotstack) -> `delivery` (guarda el MP4 en R2).
Cada etapa es un job en la tabla `jobs`; un worker los toma con `claim_next_job` y al terminar encola la siguiente. Si `settings.autoApprove` es `false`, el pipeline se detiene tras `storyboard` hasta que alguien aprueba la historia.

Variables de `settings` del espacio: `autoApprove` (por defecto `true`), `orientation` (`vertical`, `horizontal`, `square`) y `maxDurationSeconds` (10 a 300, por defecto 60).

## Ejecucion

```
npm install
cp .env.example .env
npm run dev
npm run worker
npm test
```

Con `WORKER_IN_PROCESS=true` la API procesa los jobs en el mismo proceso y no hace falta `npm run worker`.
