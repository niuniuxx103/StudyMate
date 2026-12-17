import fs from "node:fs";
import { qualityGate } from "./packages/capture/src/hash.js";
import { decodePng } from "./packages/capture/src/png.js";
const p = "work/verify/p1/fixture-slide.png";
for (const f of fs.readdirSync("work/verify/p1").filter(x=>x.endsWith(".png"))) {
  try { const g = qualityGate(decodePng(fs.readFileSync("work/verify/p1/"+f))); console.log(f, g.ok, g.reason, JSON.stringify(g.metrics)); } catch(e) {}
}
