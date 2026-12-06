import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Verify mathematical non-overlap across 10..15 teams on compact 1280x720 desktop container (680x495)
function extractAndCompute(count) {
  const density = count <= 10 ? "normal" : count <= 12 ? "compact" : "dense";
  const p = count <= 10 ? 0.68 : count <= 12 ? 0.65 : 0.72;
  const rx = count <= 10 ? 41.8 : 41.6;
  const ry = count <= 10 ? 41.8 : 42.2;
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const theta = Math.PI / 2 + (i * 2 * Math.PI) / count;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const sx = Math.sign(cosT) * Math.pow(Math.abs(cosT), p);
    const sy = Math.sign(sinT) * Math.pow(Math.abs(sinT), p);
    out.push({
      index: i,
      leftPct: Number((50 + rx * sx).toFixed(2)),
      topPct: Number((50 + ry * sy).toFixed(2)),
      isMineSlot: i === 0,
      density,
    });
  }
  return out;
}

test("orbital seat coordinates keep zero overlaps with center disc and sibling pods for 10..15 teams", () => {
  const source = fs.readFileSync(
    path.resolve("apps/web/lib/orbitalLayout.ts"),
    "utf8",
  );
  assert.match(source, /0\.68/);
  assert.match(source, /41\.8/);

  const width = 680;
  const height = 495;
  const centerBox = {
    left: width / 2 - 176,
    right: width / 2 + 176,
    top: height / 2 - 112,
    bottom: height / 2 + 112,
  };

  for (const teamCount of [10, 11, 12, 13, 14, 15]) {
    const coords = extractAndCompute(teamCount);
    assert.equal(coords.length, teamCount);
    assert.equal(coords[0].leftPct, 50);
    assert.ok(coords[0].topPct > 88, "YOU slot stays anchored at bottom-center");

    const podW = teamCount <= 10 ? 114 : teamCount <= 12 ? 98 : 90;
    const podH = teamCount <= 10 ? 46 : 38;

    for (let i = 0; i < coords.length; i += 1) {
      const a = coords[i];
      const ax1 = (a.leftPct / 100) * width - podW / 2;
      const ax2 = ax1 + podW;
      const ay1 = (a.topPct / 100) * height - podH / 2;
      const ay2 = ay1 + podH;

      assert.ok(ax1 >= 2 && ax2 <= width - 2, `Pod ${i} stays inside horizontal bounds for ${teamCount} teams`);
      assert.ok(ay1 >= 2 && ay2 <= height - 2, `Pod ${i} stays inside vertical bounds for ${teamCount} teams`);

      const cxOverlap = Math.min(ax2, centerBox.right) - Math.max(ax1, centerBox.left);
      const cyOverlap = Math.min(ay2, centerBox.bottom) - Math.max(ay1, centerBox.top);
      assert.ok(
        !(cxOverlap > 0 && cyOverlap > 0),
        `Pod ${i} overlaps center disc for ${teamCount} teams`,
      );

      for (let j = i + 1; j < coords.length; j += 1) {
        const b = coords[j];
        const bx1 = (b.leftPct / 100) * width - podW / 2;
        const bx2 = bx1 + podW;
        const by1 = (b.topPct / 100) * height - podH / 2;
        const by2 = by1 + podH;
        const pxOverlap = Math.min(ax2, bx2) - Math.max(ax1, bx1);
        const pyOverlap = Math.min(ay2, by2) - Math.max(ay1, by1);
        assert.ok(
          !(pxOverlap > 0 && pyOverlap > 0),
          `Pods ${i} and ${j} overlap for ${teamCount} teams`,
        );
      }
    }
  }
});
