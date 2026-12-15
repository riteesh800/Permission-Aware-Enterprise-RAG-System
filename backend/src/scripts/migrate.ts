import { ensurePgvector, getDb, initDb } from "../database.js";

async function main() {
  const db = getDb();
  await initDb(db);
  await ensurePgvector(db);
  await db.close();
  console.log("Database schema migration complete.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
