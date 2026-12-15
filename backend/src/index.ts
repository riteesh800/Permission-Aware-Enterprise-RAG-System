import { createApp } from "./app.js";

async function main() {
  const app = await createApp();
  const port = Number(process.env.PORT || 8000);
  const host = process.env.HOST || "0.0.0.0";
  await app.listen({ port, host });
  console.log(`Server listening on http://${host}:${port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
