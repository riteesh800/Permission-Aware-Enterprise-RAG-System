import fs from "node:fs";
import { getSettings } from "../config.js";
import { ensurePgvector, getDb, initDb } from "../database.js";
import { seed } from "../seed.js";

async function main() {
  const settings = getSettings();
  fs.mkdirSync(settings.storagePath, { recursive: true });
  const db = getDb();
  await initDb(db);
  await ensurePgvector(db);
  await seed(db);
  await db.close();
  console.log("Seed complete. Development credentials are labeled in README.md.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
