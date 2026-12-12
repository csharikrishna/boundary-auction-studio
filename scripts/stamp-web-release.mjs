// Every build gets a unique release ID, including same-commit redeploys.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
const release = { version: randomUUID() };
writeFileSync(new URL("../apps/web/public/boundary-release.json", import.meta.url), JSON.stringify(release)+"\n");
console.log("Boundary web release:", release.version);
