import "dotenv/config";
import { check } from "./check.js";
import { stopAll } from "./anvil.js";

// usage: tsx engine/cli.ts '<json CheckRequest>'
const req = JSON.parse(process.argv[2]);
check(req)
  .then((r) => console.log(JSON.stringify(r, null, 2)))
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(stopAll);
