const { uuid, stringList, ensureCollection, dropCollectionIfExists } = require("../lib/collections");

const NAME = "agent_runs";

module.exports = {
  async up(db) {
    await ensureCollection(db, NAME, {
      bsonType: "object",
      required: ["workspaceId", "jobId", "agent", "status", "model", "promptVersion", "startedAt"],
      additionalProperties: true,
      properties: {
        workspaceId: uuid,
        jobId: uuid,
        agent: { enum: ["curator", "narrator", "designer", "editor", "reviewer"] },
        status: { enum: ["started", "succeeded", "failed", "skipped"] },
        model: {
          bsonType: "object",
          required: ["provider", "name"],
          properties: {
            provider: { bsonType: "string", maxLength: 50 },
            name: { bsonType: "string", maxLength: 100 }
          }
        },
        promptVersion: { bsonType: "string", maxLength: 50 },
        inputRefs: stringList(100),
        output: { bsonType: "object" },
        validation: {
          bsonType: "object",
          required: ["passed"],
          properties: {
            passed: { bsonType: "bool" },
            errors: stringList(50)
          }
        },
        tokens: {
          bsonType: "object",
          properties: {
            input: { bsonType: ["int", "long"], minimum: 0 },
            output: { bsonType: ["int", "long"], minimum: 0 }
          }
        },
        error: { bsonType: ["string", "null"], maxLength: 4000 },
        startedAt: { bsonType: "date" },
        finishedAt: { bsonType: ["date", "null"] },
        durationMs: { bsonType: ["int", "long"], minimum: 0 },
        expiresAt: { bsonType: "date" }
      }
    });

    const collection = db.collection(NAME);
    await collection.createIndex({ workspaceId: 1, jobId: 1, startedAt: 1 }, { name: "workspace_job_started" });
    await collection.createIndex({ agent: 1, startedAt: -1 }, { name: "agent_started" });
    await collection.createIndex({ expiresAt: 1 }, { name: "retention_ttl", expireAfterSeconds: 0 });
  },

  async down(db) {
    await dropCollectionIfExists(db, NAME);
  }
};
