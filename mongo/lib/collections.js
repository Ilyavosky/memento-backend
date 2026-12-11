const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const uuid = { bsonType: "string", pattern: UUID_PATTERN };
const nullableUuid = { bsonType: ["string", "null"], pattern: UUID_PATTERN };
const positiveInt = { bsonType: ["int", "long"], minimum: 1 };
const score = { bsonType: ["double", "int"], minimum: 0, maximum: 1 };
const stringList = (maxItems) => ({ bsonType: "array", maxItems, items: { bsonType: "string", maxLength: 200 } });

async function ensureCollection(db, name, jsonSchema) {
  const validator = { $jsonSchema: jsonSchema };
  const existing = await db.listCollections({ name }, { nameOnly: true }).toArray();
  if (existing.length === 0) {
    await db.createCollection(name, { validator, validationLevel: "strict", validationAction: "error" });
    return;
  }
  await db.command({ collMod: name, validator, validationLevel: "strict", validationAction: "error" });
}

async function dropCollectionIfExists(db, name) {
  const existing = await db.listCollections({ name }, { nameOnly: true }).toArray();
  if (existing.length > 0) {
    await db.collection(name).drop();
  }
}

module.exports = { UUID_PATTERN, uuid, nullableUuid, positiveInt, score, stringList, ensureCollection, dropCollectionIfExists };
