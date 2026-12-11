const { uuid, nullableUuid, positiveInt, score, stringList, ensureCollection, dropCollectionIfExists } = require("../lib/collections");

const NAME = "media_analysis";

module.exports = {
  async up(db) {
    await ensureCollection(db, NAME, {
      bsonType: "object",
      required: ["workspaceId", "mediaId", "jobId", "version", "kind", "description", "model", "promptVersion", "createdAt"],
      additionalProperties: true,
      properties: {
        workspaceId: uuid,
        mediaId: uuid,
        jobId: uuid,
        version: positiveInt,
        kind: { enum: ["photo", "video", "audio", "note"] },
        description: { bsonType: "string", maxLength: 2000 },
        transcript: { bsonType: "string", maxLength: 20000 },
        durationSeconds: { bsonType: ["double", "int", "long"], minimum: 0 },
        capturedAt: {
          bsonType: "object",
          required: ["source"],
          properties: {
            value: { bsonType: ["date", "null"] },
            source: { enum: ["exif", "user", "filename", "inferred", "unknown"] },
            confidence: score
          }
        },
        quality: {
          bsonType: "object",
          properties: {
            sharpness: score,
            exposure: score,
            issues: stringList(20)
          }
        },
        duplicateOfMediaId: nullableUuid,
        tags: stringList(30),
        uncertainFields: stringList(20),
        model: {
          bsonType: "object",
          required: ["provider", "name"],
          properties: {
            provider: { bsonType: "string", maxLength: 50 },
            name: { bsonType: "string", maxLength: 100 }
          }
        },
        promptVersion: { bsonType: "string", maxLength: 50 },
        createdAt: { bsonType: "date" },
        expiresAt: { bsonType: "date" }
      }
    });

    const collection = db.collection(NAME);
    await collection.createIndex({ mediaId: 1, version: -1 }, { name: "media_version_unique", unique: true });
    await collection.createIndex({ workspaceId: 1, jobId: 1 }, { name: "workspace_job" });
    await collection.createIndex({ workspaceId: 1, createdAt: -1 }, { name: "workspace_created" });
    await collection.createIndex({ expiresAt: 1 }, { name: "retention_ttl", expireAfterSeconds: 0 });
  },

  async down(db) {
    await dropCollectionIfExists(db, NAME);
  }
};
