import assert from "node:assert/strict";
import test from "node:test";
import {planCashMovement,applyCashMovement} from "../src/auction/trading/money.js";
test("cash planning is pure, rejects malformed and overflowing amounts, and allows valid negative net spend",()=>{
 const a={purseLakh:1000,spentLakh:0,tradeNetLakh:0},b={purseLakh:1000,spentLakh:0,tradeNetLakh:0};
 for(const n of [-1,0.5,NaN,Infinity,1001])assert.throws(()=>planCashMovement(a,b,n));
 assert.throws(()=>planCashMovement(a,a,0));
 assert.throws(()=>planCashMovement(a,{...b,purseLakh:Number.MAX_SAFE_INTEGER},1));
 const plan=planCashMovement(a,b,300);
 assert.equal(a.purseLakh,1000);assert.equal(b.purseLakh,1000);
 applyCashMovement(a,b,plan);
 assert.deepEqual(a,{purseLakh:700,spentLakh:300,tradeNetLakh:-300});
 assert.deepEqual(b,{purseLakh:1300,spentLakh:-300,tradeNetLakh:300});
});
