import fs from "node:fs";
import assert from "node:assert/strict";

const snapshot = JSON.parse(fs.readFileSync(new URL("../data/auction-snapshot.json", import.meta.url), "utf8"));
assert.equal(snapshot.players.length, 466, "Expected 466 master player records");
assert.equal(snapshot.purchases.length, 231, "Expected 231 sold-player records from WebSocket runtime");
assert.equal(snapshot.unsoldPlayers.length, 55, "Expected 55 processed-unsold players");
assert.equal(snapshot.notReachedPlayers.length, 180, "Expected 180 not-reached players");
assert.equal(snapshot.teams.length, 10, "Expected 10 franchise teams");

const purchaseSum = snapshot.purchases.reduce((sum, item) => sum + item.priceLakh, 0);
const teamSum = snapshot.teams.reduce((sum, item) => sum + item.spentLakh, 0);
assert.equal(purchaseSum, teamSum, "Purchase total must reconcile to team spending");
assert.equal(purchaseSum, 111195, "Expected ₹1,111.95 Cr total spend (in lakh units)");

console.log("Seed validation passed", {
  players: snapshot.players.length,
  sold: snapshot.purchases.length,
  processedUnsold: snapshot.unsoldPlayers.length,
  notReached: snapshot.notReachedPlayers.length,
  teams: snapshot.teams.length,
  spendCrore: purchaseSum / 100,
});
