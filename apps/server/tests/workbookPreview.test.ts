import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { previewAuctionWorkbook } from "../src/data/workbookPreview.js";

test("bounded XLSX preview reconciles the bundled reference workbook", async()=>{
  const bytes=await readFile(new URL("../../../data/playauctiongame_R6Y88C_full_auction_results.xlsx",import.meta.url));
  const result=previewAuctionWorkbook(bytes);
  assert.equal(result.purchases,231);
  assert.equal(result.teamSummaryPlayers,231);
  assert.ok(!result.warnings.some(w=>w.includes("detail rows")), "detail and team summary counts should reconcile");
});
test("bounded XLSX preview rejects invalid archives",()=>{
  assert.throws(()=>previewAuctionWorkbook(Buffer.from("not a zip")),/Invalid XLSX/);
});
