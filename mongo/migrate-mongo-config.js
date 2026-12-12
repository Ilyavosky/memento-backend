const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

if (!process.env.MONGODB_URI) {
  throw new Error("MONGODB_URI no está configurada. Añádela al archivo memento-backend/.env.");
}

module.exports = {
  mongodb: {
    url: process.env.MONGODB_URI,
    databaseName: process.env.MONGODB_DB || "recuerdos",
    options: {
      serverSelectionTimeoutMS: 10000
    }
  },
  migrationsDir: path.join(__dirname, "migrations"),
  changelogCollectionName: "changelog",
  migrationFileExtension: ".js",
  useFileHash: false,
  moduleSystem: "commonjs"
};
