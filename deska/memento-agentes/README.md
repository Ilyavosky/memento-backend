# Memento Agentes para Deska

Tablero local de recuerdos dentro de Deska. Otros agentes de Deska pueden usar sus acciones MCP:

- `add_photo`: agrega una foto de la carpeta de la tarea, con descripción opcional.
- `add_anecdote`: agrega una anécdota escrita.
- `set_title`: pone el título del recuerdo.
- `read_memories`: lee título, anécdotas y número de fotos.

El tablero también permite agregar fotos y anécdotas a mano y guardar un collage PNG. Por las reglas de Deska, un panel con MCP no se conecta a sitios externos: este tablero vive en Deska y no envía datos al backend de Memento.

## Instalar para probarlo

1. Abre Deska en el escritorio.
2. Ve a Marketplace → Tuyos → Mis paneles → Crear un panel.
3. Elige **Cargar una carpeta** y selecciona esta carpeta (`memento-agentes`).
4. Debajo de la carpeta cargada, usa **Probar una acción** para ejecutar `add_anecdote` y verla aparecer.
5. En una tarea supervisada, pide al agente: “Agrega esta foto y una anécdota al tablero de Memento Agentes y luego lee los recuerdos”.

## Publicarlo

Agrega una carpeta `screenshots/` con 1 a 5 capturas y pulsa **Enviar…**. Una versión con MCP siempre pasa revisión antes de publicarse.
