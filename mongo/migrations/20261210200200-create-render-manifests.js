const { uuid, positiveInt, ensureCollection, dropCollectionIfExists } = require("../lib/collections");

const NAME = "render_manifests";

module.exports = {
  async up(db) {
    await ensureCollection(db, NAME, {
      bsonType: "object",
      required: ["workspaceId", "jobId", "planVersion", "version", "provider", "timeline", "output", "render", "createdAt"],
      additionalProperties: true,
      properties: {
        workspaceId: uuid,
        jobId: uuid,
        planVersion: positiveInt,
        version: positiveInt,
        provider: { enum: ["shotstack"] },
        timeline: { bsonType: "object" },
        output: {
          bsonType: "object",
          required: ["format", "orientation"],
          properties: {
            format: { enum: ["mp4"] },
            orientation: { enum: ["vertical", "horizontal", "square"] },
            resolution: { enum: ["sd", "hd", "1080"] },
            maxDurationSeconds: { bsonType: ["int", "long", "double"], minimum: 1, maximum: 600 }
          }
        },
        render: {
          bsonType: "object",
          required: ["status"],
          properties: {
            status: { enum: ["queued", "rendering", "done", "failed"] },
            providerRenderId: { bsonType: ["string", "null"], maxLength: 200 },
            progress: { bsonType: ["int", "long", "double"], minimum: 0, maximum: 100 },
            url: { bsonType: ["string", "null"], maxLength: 2000 },
            error: { bsonType: ["string", "null"], maxLength: 2000 },
            finishedAt: { bsonType: ["date", "null"] }
          }
        },
        createdAt: { bsonType: "date" },
        updatedAt: { bsonType: "date" }
      }
    });

    const collection = db.collection(NAME);
    await collection.createIndex({ workspaceId: 1, version: -1 }, { name: "workspace_version_unique", unique: true });
    await collection.createIndex({ jobId: 1 }, { name: "job" });
    await collection.createIndex(
      { "render.providerRenderId": 1 },
      { name: "provider_render_unique", unique: true, partialFilterExpression: { "render.providerRenderId": { $type: "string" } } }
    );
  },

  async down(db) {
    await dropCollectionIfExists(db, NAME);
  }
};
