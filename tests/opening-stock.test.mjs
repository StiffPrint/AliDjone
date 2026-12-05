import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.mjs";
import { apply, view, qty } from "../lib/warehouse.mjs";
import { finance } from "../lib/finance.mjs";

test("Opening inventory, legacy units, concurrent shop visibility and transit in SQLite", () => {
  const store = new Store(":memory:");
  const admin = {id:"admin",role:"admin",name:"Руководитель",shop:null};
  const manager = {id:"seller",role:"manager",name:"Продавец",shop:2};
  function run(body) {
    return store.transaction(() => {
      const before = store.read(), after = structuredClone(before);
      const result = apply(after, body, admin);
      store.save(before, after);
      return result;
    });
  }
  try {
    const old = {id:"old",kind:"phone",barcode:"old",name:"Прежняя карточка",sell:100,buy:null};
    const empty = store.read(), legacy = structuredClone(empty);
    legacy.products.push(old);
    legacy.balances.old = [2,0,0];
    store.save(empty, legacy);
    run({action:"attach_legacy", product:"old",shop:0,serials:["OLD-1","OLD-2"]});
    assert.equal(qty(store.read(),"old",0),2);
    const product = {kind:"phone",name:"Galaxy A55",color:"Графит",ramGb:8,storageGb:256,buy:900,sell:1000};
    const graphite = run({action:"product",product:{...product,barcode:"1001"}});
    const blue = run({action:"product",product:{...product,color:"Синий",storageGb:128,barcode:"1002"}});
    const id = run({action:"create",type:"receipt",shop:0,opening:true});
    for (const [product, serials] of [[graphite,["SN-1","SN-2"]],[blue,["SN-3"]]]) {
      run({action:"line",id,product,quantity:1});
      const line = store.read().documents[0].lines.at(-1).id;
      for (const serial of serials) run({action:"scan",id,line,serial});
      assert.throws(()=>run({action:"scan",id,line,serial:serials[0]}));
      assert.equal(store.read().documents[0].lines.at(-1).quantity, serials.length);
    }
    assert.equal(qty(store.read(),graphite,0),0);
    run({action:"post",id});
    assert.equal(store.read().documents[0].opening,true);
    const transfer = run({action:"create",type:"transfer",shop:0,to:1});
    run({action:"serial_add",id:transfer,serial:"SN-1"});
    run({action:"post",id:transfer});
    const s = store.read(), remote = view(s,manager);
    assert.deepEqual(remote.products.find(p=>p.id===graphite).availability,{shops:[1,0,0],transit:1});
    assert.deepEqual(remote.products.find(p=>p.id===blue).availability,{shops:[1,0,0],transit:0});
    assert.equal(remote.documents.length,0);
    assert.equal(remote.units.length,0);
    assert.ok(remote.products.every(p=>!("buy" in p)));
    assert.ok(!("cash" in remote));
    assert.throws(()=>finance(s,manager,{shop:0}));
    assert.equal(finance(s,manager,{shop:2}).profit,undefined);
  } finally { store.close(); }
});
