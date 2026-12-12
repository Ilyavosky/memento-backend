const path = require("node:path");

module.exports = {
  mongodb: {
    url: process.env.MONGODB_URI || "mongodb://localhost:27017",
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
