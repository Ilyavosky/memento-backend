const { uuid, positiveInt, stringList, ensureCollection, dropCollectionIfExists } = require("../lib/collections");

const NAME = "story_plans";

module.exports = {
  async up(db) {
    await ensureCollection(db, NAME, {
      bsonType: "object",
      required: ["workspaceId", "jobId", "version", "status", "tone", "moments", "createdAt"],
      additionalProperties: true,
      properties: {
        workspaceId: uuid,
        jobId: uuid,
        version: positiveInt,
        status: { enum: ["draft", "approved", "superseded"] },
        tone: { enum: ["warm", "funny", "nostalgic", "epic", "minimal"] },
        title: { bsonType: "string", maxLength: 200 },
        moments: {
          bsonType: "array",
          maxItems: 60,
          items: {
            bsonType: "object",
            required: ["id", "title", "mediaIds"],
            properties: {
              id: { bsonType: "string", maxLength: 64 },
              title: { bsonType: "string", maxLength: 200 },
              startsAt: { bsonType: ["date", "null"] },
              mediaIds: { bsonType: "array", minItems: 1, maxItems: 60, items: uuid },
              narration: { bsonType: "string", maxLength: 1000 },
              sources: stringList(20),
              uncertainFields: stringList(20)
            }
          }
        },
        approval: {
          bsonType: "object",
          required: ["by", "at"],
          properties: {
            by: uuid,
            at: { bsonType: "date" }
          }
        },
        createdAt: { bsonType: "date" },
        updatedAt: { bsonType: "date" }
      }
    });

    const collection = db.collection(NAME);
    await collection.createIndex({ workspaceId: 1, version: -1 }, { name: "workspace_version_unique", unique: true });
    await collection.createIndex({ jobId: 1 }, { name: "job" });
    await collection.createIndex({ workspaceId: 1, status: 1 }, { name: "workspace_status" });
  },

  async down(db) {
    await dropCollectionIfExists(db, NAME);
  }
};
