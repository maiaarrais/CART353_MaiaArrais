const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "script.js"), "utf8");

async function game({
  missing = [],
  reducedMotion = false,
  saved = null,
  autoStart = true,
  withAudio = false,
  seed = 42
} = {}) {
  const audioCalls = [];
  const audioEngine = Object.fromEntries(
    ["unlock", "update", "play", "setMuted"].map((name) => [
      name,
      (...args) => audioCalls.push({ name, args })
    ])
  );
  const draws = [],
    paint = [],
    elements = new Map();
  const documentListeners = new Map(),
    windowListeners = new Map();
  const listen = (map) => (name, callback) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(callback);
  };
  let persisted = saved;
  let randomSeed = seed;
  const seededMath = Object.create(Math);
  seededMath.random = () =>
    (randomSeed = (Math.imul(1664525, randomSeed) + 1013904223) >>> 0) / 4294967296;
  const context = new Proxy(
    {
      createRadialGradient: () => ({ addColorStop() {} }),
      createLinearGradient: () => ({ addColorStop() {} }),
      measureText: (text) => ({ width: String(text).length * 7 }),
      clip: () => paint.push({ kind: "clip" }),
      drawImage: (image, ...args) => {
        assert(image.width > 0, "drawing a loaded image or fallback");
        assert(args.every(Number.isFinite), "finite drawing coordinates");
        draws.push(args);
        paint.push({ kind: "image", image });
      }
    },
    { get: (target, key) => target[key] || (() => {}) }
  );
  const element = () => ({
    width: 1000,
    height: 542,
    clientWidth: 1000,
    clientHeight: 542,
    offsetWidth: 1000,
    offsetHeight: 542,
    clientLeft: 0,
    clientTop: 0,
    dataset: {},
    style: { setProperty() {} },
    value: 0,
    textContent: "",
    innerHTML: "",
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    focus() {},
    scrollIntoView() {},
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    children: [],
    prepend() {},
    appendChild() {},
    remove() {},
    querySelectorAll: () => [],
    getContext: () => context,
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 1000, height: 542 })
  });
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  class Image {
    width = 2048;
    height = 2048;
    naturalWidth = 2048;
    complete = true;
    set src(value) {
      assert(fs.existsSync(path.join(__dirname, "..", value)), `asset exists: ${value}`);
      queueMicrotask(() =>
        missing.some((name) => value.endsWith(name)) ? this.onerror() : this.onload()
      );
    }
  }
  const sandbox = {
    console: { warn() {}, log() {} },
    Image,
    Math: seededMath,
    document: {
      getElementById: get,
      querySelector: get,
      querySelectorAll: () => [],
      createElement: element,
      addEventListener: listen(documentListeners)
    },
    window: {
      devicePixelRatio: 1,
      createCafeAudio: withAudio ? () => audioEngine : undefined,
      matchMedia: () => ({ matches: reducedMotion }),
      addEventListener: listen(windowListeners),
      scrollTo() {}
    },
    localStorage: {
      getItem: () => (persisted == null ? null : JSON.stringify(persisted)),
      setItem(key, value) {
        persisted = JSON.parse(value);
      }
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    performance: { now: () => 0 }
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  const run = (code) => vm.runInContext(code, sandbox);
  await run("assetsReady");
  if (autoStart) await run("startDay()");
  const dispatch = async (surface, type, event = {}) => {
    for (const callback of (surface === "window" ? windowListeners : documentListeners).get(type) ||
      [])
      callback(event);
    await Promise.resolve();
  };
  return { run, draws, paint, elements, dispatch, audioCalls, saved: () => persisted };
}

const step = `updateTeamMotion(0.05); updateStaff(0.05);`;

test("missing portraits get drawable fallbacks and do not block the day", async () => {
  const { run } = await game({
    missing: ["student.png", "student-back.png", "Barista1.png", "barista2.png", "Manager.png"]
  });
  assert.equal(run("running"), true);
  assert.equal(run("failedAssets.length"), 0);
  assert.equal(run("sceneAssets.student.fallback"), true);
  assert.equal(run("sceneAssets.baristaKai.fallback"), true);
  run("drawCafe(); drawShopBaristas();");
});

test("missing essential room art blocks opening with a useful message", async () => {
  const { run, elements } = await game({ missing: ["scene.png"] });
  assert.equal(run("running"), false);
  assert.match(elements.get("message").textContent, /scene.png/);
});

test("named staff identities survive old saves and hiring previews follow the next employee", async () => {
  const { run, elements } = await game();
  assert.equal(run('staffSprite({name:"Juno"})'), "barista");
  assert.equal(run('staffSprite({name:"Rue"})'), "barista2");
  assert.equal(run('staffSprite({name:"Kai"})'), "baristaKai");
  run("updateSetup()");
  assert.equal(elements.get("shopBaristaName").textContent, "Hire Rue");
  run("hireStaff()");
  assert.equal(elements.get("shopBaristaName").textContent, "Hire Kai");
  run("hireStaff()");
  assert.equal(elements.get("shopBaristaName").textContent, "Team complete");
});

test("staff reserve orders, walk before taking them, and route around furniture", async () => {
  const { run } = await game();
  run(`staff = [{name:'Juno',speed:1,energy:100,rest:0,cd:0,role:'floor'}, {name:'Rue',speed:1,energy:100,rest:0,cd:0,role:'floor'}];
    seatCustomer('student',{name:'Guest',drink:'tea'},0,{state:'waiting'});
    updateStaff(0.05);`);
  assert.equal(run("tickets.length"), 0, "ordering waits until arrival");
  assert.equal(run('staff.filter(m=>m.job?.kind === "order").length'), 1, "one claim per guest");
  run(`for(let frame=0; frame<350 && !tickets.length; frame++){ ${step} }`);
  assert.equal(run("tickets.length"), 1);
  assert.equal(run("staff[0].scene.arrived"), true);
  assert.equal(
    run(`staffWalkPath({x:890,y:340},tableServicePoint(0)).every(p =>
    !tablePositions.slice(0,cafe.tables).map(tableFootprint).some(b=>p.x>b.left && p.x<b.right && p.y>b.top && p.y<b.bottom))`),
    true
  );
});

test("drinks travel with staff; interruptions return them to the counter", async () => {
  const { run } = await game();
  run(`staff[0].cd=0;
    seatCustomer('regular',{name:'Guest',drink:'tea'},0,{state:'waiting'});
    tickets=[{id:customers[0].id,drink:'tea',state:'ready',price:5}];
    updateStaff(0.05);
    for(let frame=0; frame<300 && tickets[0]?.state!=='staff-carried'; frame++){ ${step} }`);
  assert.equal(run("tickets[0].state"), "staff-carried");
  assert.equal(run("customers[0].state"), "waiting", "collection does not serve remotely");
  assert.equal(run('nextServiceTicket("ready")'), undefined, "manager cannot pick up staff drinks");
  run("staff[0].energy=90; restStaff(0)");
  assert.equal(run("tickets[0].state"), "ready");
  assert.equal(run("staff[0].job"), null);
});

test("delivery follows a moved guest and serves exactly once", async () => {
  const { run } = await game();
  run(`staff[0].cd=0;
    seatCustomer('regular',{name:'Guest',drink:'tea'},0,{state:'waiting'});
    tickets=[{id:customers[0].id,drink:'tea',state:'ready',price:5}];
    updateStaff(0.05);
    for(let frame=0; frame<300 && tickets[0]?.state!=='staff-carried'; frame++){ ${step} }
    movePartyTo(customers[0].id,1);
    for(let frame=0; frame<500 && tickets.length; frame++){ ${step} }`);
  assert.equal(run("customers[0].state"), "drinking");
  assert.equal(run("customers[0].drinksServed"), 1);
  assert.equal(run("tickets.length"), 0);
  run(`for(let frame=0; frame<80; frame++){ ${step} }`);
  assert.equal(run("customers[0].drinksServed"), 1);
});

test("repair work waits for arrival; zero time freezes motion", async () => {
  const { run } = await game();
  run(`staff[0].scene={x:900,y:500,moving:false,arrived:true,facing:1};
    problems=[{id:99,kind:'spill',table:0}]; handleProblem(99,true);
    updateTeamMotion(0.05); updateOperations(0.05);`);
  assert.equal(run("staff[0].assignment.time"), 7);
  const before = run("JSON.stringify(staff[0].scene)");
  run("updateTeamMotion(0); updateStaff(0);");
  assert.equal(run("JSON.stringify(staff[0].scene)"), before);
  run(
    "for(let frame=0; frame<500 && staff[0].assignment; frame++){updateTeamMotion(0.05);updateOperations(0.05);}"
  );
  assert.equal(run("problems.some(p=>p.id===99)"), false);
});

test("seated animation and selection use the same pose, with reduced motion respected", async () => {
  const { run } = await game();
  run(`seatCustomer('social',{name:'Guest',drink:'latte'},0,{state:'drinking',timer:6});
    customers[0].x=customers[0].targetX; customers[0].y=customers[0].targetY;`);
  const pose = run("JSON.stringify(seatedMotion(customers[0]))");
  run("emergenceClock+=0.4");
  assert.notEqual(run("JSON.stringify(seatedMotion(customers[0]))"), pose);
  assert.equal(
    run(
      `(()=>{const b=guestBounds(customers[0]);return guestAtPoint({inside:true,x:customers[0].x,y:b.top+12})?.id})()`
    ),
    0
  );
  assert.equal(run("guestAtPoint({inside:true,x:5,y:5})"), undefined);
  run("drawCafe();drawCustomers();drawDraggedParty();");
  const reduced = await game({ reducedMotion: true });
  assert.equal(
    reduced.run('JSON.stringify(seatedMotion({state:"drinking",type:"social",id:1,timer:6}))'),
    "{}"
  );
});

test("fully furnished cafés have reachable service points for every table", async () => {
  const { run } = await game();
  run("cafe.tables=6");
  for (let layout = 0; layout < 5; layout++) {
    run("tablePositions=createTableLayout()");
    for (let table = 0; table < 6; table++) {
      const distance = run(
        `(()=>{const target=tableServicePoint(${table});const route=staffWalkPath({x:890,y:340},target);const end=route.at(-1);return Math.hypot(end.x-target.x,end.y-target.y)})()`
      );
      assert(distance < 35, `table ${table + 1} can be served from a nearby aisle (${distance}px)`);
    }
  }
});

test("a complete day with three employees runs through service and closing", async () => {
  const { run } = await game();
  run(`hireStaff();hireStaff();
    staff=cafe.staff.map(m=>({...m,role:'floor',energy:100,cd:0,rest:0}));
    for(let frame=1;frame<=2000 && running;frame++) {
      for(const party of [...waitingParties]) {
        const table=availableTables(party.size)[0];
        if(table!=null) seatWaiting(party.id,table);
      }
      gameLoop(frame*50);
    }`);
  assert.equal(run("running"), false);
  assert(
    run("Object.values(customerSpending).reduce((n,s)=>n+s.served,0)") > 0,
    "staff completed service"
  );
});

test("old saves get entry wages; pay is reserved once and expenses respect the remaining cash", async () => {
  const { run, saved } = await game();
  assert.equal(run("staffWage(cafe.staff[0])"), 4);
  assert.equal(run("cafe.budget"), 146);
  assert.equal(saved().budget, 146, "reservation persists before service");
  await run("startDay()");
  assert.equal(run("cafe.budget"), 146, "double opening cannot double charge");
  run("sales=20;endDay()");
  assert.equal(run("cafe.budget"), 166, "closing adds earnings without deducting wages twice");
  run("endDay()");
  assert.equal(run("cafe.budget"), 166, "double closing is harmless");
});

test("raises require four complete worked shifts, are automatic and capped", async () => {
  const { run, elements } = await game({ autoStart: false });
  run("cafe.staff[0].shifts=3");
  await run("startDay()");
  assert.equal(run("shiftPayroll[0].wage"), 4);
  run("timeLeft=0;sales=20;endDay()");
  assert.equal(run("staffWage(cafe.staff[0])"), 5);
  assert.match(elements.get("payrollReceipt").innerHTML, /Juno: \$5/);
  assert.match(elements.get("payrollReceipt").innerHTML, /Shift profit/);
  await run("startDay()");
  assert.equal(run("shiftPayroll[0].wage"), 5);
  run("endDay()");
  assert.equal(run("cafe.staff[0].shifts"), 4, "early closing earns no experience");
  run("cafe.staff[0].shifts=400");
  assert.equal(run("staffWage(cafe.staff[0])"), 7);
});

test("unaffordable payroll blocks opening; a solo shift remains possible", async () => {
  const { run, elements } = await game({ autoStart: false });
  run("cafe.budget=2;updateSetup()");
  assert.equal(elements.get("openCafeButton").disabled, true);
  await run("startDay()");
  assert.equal(run("running"), false);
  assert.equal(run("cafe.budget"), 2);
  run("toggleShift(0)");
  assert.equal(elements.get("openCafeButton").disabled, false);
  await run("startDay()");
  assert.equal(run("running"), true);
  assert.equal(run("staff.length"), 0);
  assert.equal(run("cafe.budget"), 2);
  run("timeLeft=0;endDay()");
  assert.equal(run("completedShifts(cafe.staff[0])"), 0, "off-shift staff earn no experience");
});

test("only scheduled staff are paid, experienced staff survive reloads, and hires start at entry wage", async () => {
  const first = await game({ autoStart: false });
  first.run("hireStaff();cafe.staff[0].shifts=8;toggleShift(1)");
  const reloaded = await game({ saved: first.saved() });
  assert.equal(reloaded.run("staff.length"), 1);
  assert.equal(reloaded.run("shiftPayroll[0].wage"), 6);
  assert.equal(reloaded.run("cafe.budget"), 84);
  assert.equal(reloaded.run("staffWage(cafe.staff[1])"), 4);
  reloaded.run("timeLeft=0;endDay()");
  assert.equal(reloaded.run("cafe.staff[0].shifts"), 9);
  assert.equal(reloaded.run("completedShifts(cafe.staff[1])"), 0);
});

test("failed artwork loading never charges wages", async () => {
  const { run } = await game({ missing: ["scene.png"] });
  assert.equal(run("cafe.budget"), 150);
  assert.equal(run("shiftPayroll.length"), 0);
});

test("visual special selection preserves pricing and stock rules", async () => {
  const { run, elements } = await game({ autoStart: false });
  run('chooseSpecial("pastry")');
  assert.equal(run("cafe.special.kind"), "pastry");
  assert.equal(run("cafe.special.price"), 8);
  assert.match(elements.get("specialCards").innerHTML, /aria-pressed="true"/);
  assert.match(elements.get("setupSupplies").innerHTML, /ui-milk-painted\.png/);
  const before = run("cafe.budget");
  run('restock("milk",false,true)');
  assert.equal(run("cafe.budget"), before - 4);
  assert.equal(run("cafe.stock.milk"), 11);
});

test("new game clears progression, wages, inventory, team and upgrades with fresh independent defaults", async () => {
  const { run, saved, elements } = await game({ autoStart: false });
  run(`cafe.budget=900;cafe.day=12;cafe.lives=1;cafe.unlocked=2;cafe.wifi=3;
    cafe.sound=2;cafe.tables=6;cafe.stock.milk=0;cafe.staff[0].shifts=16;
    cafe.staff[0].onShift=false;cafe.staff.push({name:'Rue',shifts:8});
    cafe.regulars={Noor:{visits:7}};cafe.rating=4.9;
    requestNewGame();`);
  assert.equal(elements.get("newGameDialog").open, true);
  assert.equal(run("cafe.day"), 12, "requesting a reset does not clear anything");
  run("startNewGame()");
  assert.equal(saved().day, 1);
  assert.equal(saved().budget, 150);
  assert.equal(saved().lives, 5);
  assert.equal(saved().unlocked, 0);
  assert.equal(saved().tables, 3);
  assert.equal(saved().wifi, 0);
  assert.equal(saved().staff.length, 1);
  assert.equal(run("completedShifts(cafe.staff[0])"), 0);
  assert.equal(run("payrollTotal()"), 4);
  assert.equal(saved().stock.milk, 6);
  assert.deepEqual(saved().regulars, {});
  assert.equal(elements.get("newGameDialog").open, false);
  run("cafe.stock.milk=1;startNewGame()");
  assert.equal(run("cafe.stock.milk"), 6, "subsequent resets never mutate pristine defaults");
});

test("room drawers are exclusive and choosing a party opens seating in the room", async () => {
  const { run, elements } = await game();
  run('toggleSceneDrawer("team")');
  assert.equal(elements.get("teamDrawer").hidden, false);
  run('toggleSceneDrawer("attention")');
  assert.equal(elements.get("teamDrawer").hidden, true);
  assert.equal(elements.get("attentionDrawer").hidden, false);
  run('openFocus("machine")');
  assert.equal(elements.get("attentionDrawer").hidden, true);
  run(
    'waitingParties=[{id:1,who:{name:"Noor"},size:1,type:"regular",wait:12}];openFocus("waiting",1)'
  );
  assert.equal(elements.get("attentionDrawer").hidden, true);
  assert.equal(elements.get("seatingPrompt").hidden, false);
  run("showSeatingOptions()");
  assert.equal(elements.get("attentionDrawer").hidden, false);
  assert.equal(elements.get("seatingPlanner").hidden, false);
});

test("walking cadence follows ground distance and reduced motion stays still", async () => {
  const { run } = await game();
  const before = run("JSON.stringify(walkingPose(20,0))");
  run("emergenceClock+=10");
  assert.equal(
    run("JSON.stringify(walkingPose(20,0))"),
    before,
    "stopped feet do not cycle with time"
  );
  assert.notEqual(run("JSON.stringify(walkingPose(35,0))"), before);
  assert.equal(run("walkingPose(33,0).liftRight"), 0);
  assert(run("walkingPose(33,0).liftLeft") > 0);
  assert(run("walkingPose(99,0).liftRight") > 0);
  run('staff[0].role="floor";staff[0].scene={x:900,y:500};updateTeamMotion(0.1)');
  assert(run("staff[0].scene.walkDistance") > 0);
  const distance = run("staff[0].scene.walkDistance");
  run("updateTeamMotion(0)");
  assert.equal(run("staff[0].scene.walkDistance"), distance);
  const reduced = await game({ reducedMotion: true });
  assert.equal(reduced.run("walkingPose(50).stride"), 0);
  run('drawCharacter("barista",300,300,114,ctx,{walking:true,distance:30})');
});

test("smoothed aisle segments clear furniture and guest strides stop on pause and arrival", async () => {
  const { run } = await game();
  run("cafe.tables=6;tablePositions=createTableLayout()");
  for (let table = 0; table < 6; table++) {
    assert.equal(
      run(`(()=>{const route=staffWalkPath({x:890,y:340},tableServicePoint(${table}));
      const furniture=tablePositions.slice(0,cafe.tables).map(tableFootprint);
      return route.slice(1).every((b,index)=>{const a=route[index];
        const count=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/2);
        for(let i=0;i<=count;i++) {const x=a.x+(b.x-a.x)*i/count,y=a.y+(b.y-a.y)*i/count;
          if(furniture.some(box=>x>box.left && x<box.right && y>box.top && y<box.bottom)) return false;}
        return true;});})()`),
      true,
      `aisle route to table ${table + 1} stays clear`
    );
  }
  run(`seatCustomer('regular',{name:'Walker',drink:'tea'},0,{state:'walking'});
    for(let frame=0;frame<1000;frame++) {
      if(moveGuestTo(customers[0],{x:customers[0].targetX,y:customers[0].targetY},.05,110)) break;
    }`);
  assert.equal(
    run("Math.hypot(customers[0].x-customers[0].targetX,customers[0].y-customers[0].targetY)<.01"),
    true
  );
  const before = run("JSON.stringify([customers[0].x,customers[0].y,customers[0].walkDistance])");
  run("moveGuestTo(customers[0],entrance,0,130)");
  assert.equal(
    run("JSON.stringify([customers[0].x,customers[0].y,customers[0].walkDistance])"),
    before
  );
});

test("automatic brewing cannot take remote orders before a barista reaches the guest", async () => {
  const { run } = await game();
  run(`seatCustomer('regular',{name:'Noor',drink:'tea'},0,{state:'waiting'});
    staff[0].cd=0;updateTickets(.05);updateStaff(.05);`);
  assert.equal(run("tickets.length"), 0, "brewing is not a shortcut around table service");
  run(
    `for(let frame=0;frame<500&&!tickets.length;frame++){updateTeamMotion(.05);updateStaff(.05);}`
  );
  assert.equal(run("tickets.length"), 1);
  assert.equal(run("staff[0].scene.arrived"), true);
});

test("action poses ease in and out and remain tied to actual task progress", async () => {
  const { run } = await game();
  assert.equal(run('actionPose("clean",0).reach'), 0);
  assert.equal(run('actionPose("clean",1).reach'), 0);
  assert.equal(run('actionPose("clean",.5).reach'), 1);
  run(`problems=[{id:98,kind:'spill',table:0}];handleProblem(98,true);`);
  assert.equal(run("workerActivity(staff[0],0).progress"), 0, "walking to work is not working");
  const before = run("JSON.stringify(workerActivity(staff[0],0))");
  run("updateOperations(0)");
  assert.equal(run("JSON.stringify(workerActivity(staff[0],0))"), before);
  const reduced = await game({ reducedMotion: true });
  assert.equal(reduced.run('actionPose("clean",.5).stroke'), 0);
  assert.equal(reduced.run('actionPose("repair",.5).lean'), 0);
});

test("a successful delivery creates one settling cup and pause does not advance it", async () => {
  const { run, draws } = await game();
  run(`seatCustomer('regular',{name:'Noor',drink:'tea'},0,{state:'waiting'});
    staff[0].scene={x:400,y:300,arrived:true};
    tickets=[{id:customers[0].id,drink:'tea',state:'staff-carried',price:5}];
    serve(customers[0],staff[0]);`);
  assert.equal(run('actionEffects.filter(e=>e.kind==="serve").length'), 1);
  assert.equal(run("customers[0].drinkPlacedAt"), 0.48);
  const before = run("JSON.stringify(actionEffects)");
  run("drawActionEffects(ctx);drawActionEffects(ctx);serve(customers[0],staff[0]);");
  assert.equal(
    run("JSON.stringify(actionEffects)"),
    before,
    "drawing neither replays nor advances the event"
  );
  assert(draws.length > 0);
  run("emergenceClock=.6;drawCafe();drawCustomers()");
  assert.equal(run("emergenceClock>=customers[0].drinkPlacedAt"), true);
});

test("all illustrated work actions, brewing states and reduced-motion variants render safely", async () => {
  for (const reducedMotion of [false, true]) {
    const { run } = await game({ reducedMotion });
    run(`staff[0].scene={x:400,y:300,arrived:true,moving:false};
      for(const kind of ['order','clean','stock','repair','rest']) {
        const task={kind,table:0,time:.5,total:1};
        drawWorkerActivity(staff[0],0,{x:400,y:300,moving:false},{kind,task,arrived:true,progress:.5},ctx);
        drawCharacter('barista',400,300,114,ctx,{action:actionPose(kind,.5)});
      }
      for(const state of ['brewing','ready']) {
        tickets=[{id:1,drink:'latte',state,timer:2}];drawBrewStation(ctx);
      }
      problems=[{id:3,kind:'spill',table:0,assigned:'Juno'}];
      staff[0].assignment={problemId:3,time:3,total:7};drawProblems(ctx);
      queueActionEffect('complete',{at:{x:300,y:300}},.65);emergenceClock+=.2;drawActionEffects(ctx);`);
  }
});

test("refresh offers a paused full-shift resume without charging wages again", async () => {
  const first = await game();
  first.run(`timeLeft=31.25;sales=19;stock.cups=7;stock.milk=3;
    staff[0].energy=63;staff[0].role='floor';gameSpeed=1;
    quietTable=1;walkInsHeldFor=6;walkInHoldCooldown=24;
    seatCustomer('regular',{name:'Noor',drink:'tea'},0,{state:'waiting',timer:4});
    tickets=[{id:customers[0].id,drink:'tea',state:'brewing',timer:1.2,price:5,stockUsed:true}];
    waitingParties=[{id:8,type:'student',who:{name:'Ana',drink:'tea'},size:1,wait:9}];
    requests=[{id:9,kind:'music',ttl:7,title:'Music?',text:'Quieter?',yes:'Yes',no:'No',data:{ref:customers[0].id,dir:-2}}];
    reservations=[{id:10,type:'regular',who:{name:'Leo',drink:'tea'},table:1,size:1,at:35,state:'booked',wait:8,held:true}];
    addEvent('Noor is waiting at Table 1.');saveGame();`);
  const saved = first.saved();
  assert.equal(first.run("validShift(cafe.activeShift)"), true);
  const second = await game({ saved, autoStart: false });
  assert.equal(second.run("running"), false, "loading waits for an explicit resume");
  assert.equal(second.elements.get("resumeShiftButton").hidden, false);
  assert.equal(second.elements.get("prepareCafeButton").hidden, true);
  assert.match(second.elements.get("resumeSummary").textContent, /32s left/);
  await second.run("resumeDay()");
  assert.equal(second.run("running"), true);
  assert.equal(second.run("paused"), true);
  assert.equal(second.run("cafe.budget"), 146);
  assert.equal(second.run("sales"), 19);
  assert.equal(second.run("timeLeft"), 31.25);
  assert.equal(second.run("stock.cups"), 7);
  assert.equal(second.run("stock.milk"), 3);
  assert.equal(second.run("staff[0].energy"), 63);
  assert.equal(second.run("staff[0].role"), "floor");
  assert.equal(second.run("tickets[0].timer"), 1.2);
  assert.equal(second.run("requests[0].ttl"), 7);
  assert.equal(second.run("reservations[0].held"), true);
  assert.equal(second.run("waitingParties[0].wait"), 9);
  assert.equal(second.run("gameSpeed"), 1);
  assert.equal(second.run("quietTable"), 1);
  second.run("gameLoop(20000)");
  assert.equal(second.run("timeLeft"), 31.25, "time away never fast-forwards the shift");
  assert.equal(second.run("tickets[0].timer"), 1.2);
  const third = await game({ saved: second.saved() });
  assert.equal(third.run("cafe.budget"), 146, "repeated reloads never double-charge");
  assert.equal(third.run("sales"), 19);
  third.run("endDay();endDay()");
  assert.equal(third.run("cafe.budget"), 165, "earnings settle exactly once");
  assert.equal(third.saved().activeShift, undefined);
  assert.equal(third.saved().stock.cups, 7);
  const next = await game({ saved: third.saved(), autoStart: false });
  assert.equal(next.elements.get("resumeShiftButton").hidden, true);
  await next.run("startDay()");
  assert.equal(next.run("cafe.budget"), 161, "only the new shift charges a new wage");
});

test("carried drinks reconnect to their original tickets and deliver once after reload", async () => {
  const first = await game();
  first.run(`staff[0].cd=0;seatCustomer('regular',{name:'Noor',drink:'tea'},0,{state:'waiting'});
    tickets=[{id:customers[0].id,drink:'tea',state:'ready',timer:0,price:5}];
    for(let frame=0;frame<500&&tickets[0].state!=='staff-carried';frame++){updateTeamMotion(.05);updateStaff(.05);}
    saveGame();`);
  assert.equal(first.run("tickets[0].state"), "staff-carried");
  const second = await game({ saved: first.saved() });
  assert.equal(second.run("staff[0].job.tickets[0]===tickets[0]"), true);
  assert.equal(second.run('nextServiceTicket("ready")'), undefined);
  second.run(
    `paused=false;for(let frame=0;frame<700&&tickets.length;frame++){updateTeamMotion(.05);updateStaff(.05);}`
  );
  assert.equal(second.run("tickets.length"), 0);
  assert.equal(second.run("customers[0].drinksServed"), 1);
  const earned = second.run("sales");
  second.run("for(let frame=0;frame<50;frame++){updateTeamMotion(.05);updateStaff(.05);}");
  assert.equal(second.run("sales"), earned);
});

test("paid supply orders and repair work resume their remaining timers and finish once", async () => {
  const first = await game();
  first.run(`restock('milk');restock('cups',true);
    problems=[{id:55,kind:'spill',table:0,title:'Spill',detail:'A spill'}];handleProblem(55,true);
    managerTask.time=1.5;deliveries[0].time=2.5;staff[0].assignment.time=3;
    managerActor.scene={x:820,y:230,arrived:true};staff[0].scene={x:400,y:300,arrived:true};saveGame();`);
  assert.equal(first.run("sales"), -13);
  const second = await game({ saved: first.saved() });
  assert.equal(second.run("managerTask.time"), 1.5);
  assert.equal(second.run("deliveries[0].time"), 2.5);
  assert.equal(second.run("staff[0].assignment.time"), 3);
  assert.equal(second.run("sales"), -13);
  second.run("for(let frame=0;frame<50;frame++)updateOperations(.1)");
  assert.equal(second.run("stock.milk"), 11);
  assert.equal(second.run("stock.cups"), 20);
  assert.equal(second.run("operationsStats.fixed"), 1);
  assert.equal(second.run("problems.length"), 0);
  assert.equal(second.run("sales"), -13);
});

test("relationship episodes and customer memory survive without replaying their history", async () => {
  const first = await game();
  first.run(`emergenceClock=18;seenLinks.add('buzz12');
    neighbourEpisodes.set('pair',{duration:3,recorded:true});
    neighbourCooldowns.set('pair',16);neighbourReactions.set(4,{kind:'study',at:17});
    emergenceMoments.set('study',{kind:'company',text:'A good study spot',at:16});
    cafe.regulars.Noor={drink:'tea',visits:3,mood:2};saveGame();`);
  const second = await game({ saved: first.saved() });
  assert.equal(second.run("emergenceClock"), 18);
  assert.equal(second.run('seenLinks.has("buzz12")'), true);
  assert.equal(second.run('neighbourEpisodes.get("pair").recorded'), true);
  assert.equal(second.run('neighbourCooldowns.get("pair")'), 16);
  assert.equal(second.run("neighbourReactions.get(4).kind"), "study");
  assert.equal(second.run("emergenceMoments.size"), 1);
  assert.equal(second.run("cafe.regulars.Noor.visits"), 3);
});

test("page hiding, tab hiding and completed input save the latest state immediately", async () => {
  const first = await game();
  first.run("sales=8;timeLeft=48");
  await first.dispatch("window", "pagehide");
  assert.equal(first.saved().activeShift.state.sales, 8);
  first.run('sales=11;document.visibilityState="hidden"');
  await first.dispatch("document", "visibilitychange");
  assert.equal(first.saved().activeShift.state.sales, 11);
  first.run("sales=13;quietTable=1");
  await first.dispatch("document", "click");
  assert.equal(first.saved().activeShift.state.sales, 13);
  assert.equal(first.saved().activeShift.state.quietTable, 1);
});

test("live play checkpoints periodically without saving every frame", async () => {
  const first = await game();
  first.run("gameLoop(50)");
  assert.equal(first.saved().activeShift.state.timeLeft, 60);
  first.run("for(let frame=2;frame<=30;frame++)gameLoop(frame*50)");
  assert(first.saved().activeShift.state.timeLeft < 60);
  assert(first.saved().activeShift.state.timeLeft >= first.run("timeLeft"));
  assert(first.saved().activeShift.state.timeLeft - first.run("timeLeft") < 0.75);
});

test("failed artwork and unreadable shift saves cannot silently restart or charge again", async () => {
  const first = await game();
  const failed = await game({ saved: first.saved(), missing: ["scene.png"] });
  assert.equal(failed.run("running"), false);
  assert.equal(failed.run("cafe.budget"), 146);
  assert(failed.saved().activeShift);
  assert.match(failed.elements.get("resumeSummary").textContent, /scene.png/);
  const corrupted = JSON.parse(JSON.stringify(first.saved()));
  delete corrupted.activeShift.state.tickets;
  const unreadable = await game({ saved: corrupted });
  assert.equal(unreadable.run("running"), false);
  assert.equal(unreadable.run("cafe.budget"), 146);
  assert.equal(unreadable.elements.get("resumeShiftButton").disabled, true);
  assert.match(unreadable.elements.get("resumeSummary").textContent, /could not be read/);
  assert(unreadable.saved().activeShift, "keep the original data rather than silently erasing it");
  unreadable.run("startNewGame()");
  assert.equal(unreadable.saved().activeShift, undefined);
  assert.equal(unreadable.saved().budget, 150);
  assert.equal(unreadable.elements.get("prepareCafeButton").hidden, false);
});

const neighbouringGuests = `
  seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'drinking'});
  seatCustomer('social',{name:'Ana',drink:'latte'},1,{state:'drinking'});
  customers[0].x=100;customers[0].y=300;
  customers[1].x=220;customers[1].y=300;
  applyNeighborEffects(customers,1);applyNeighborEffects(customers,1);
`;

test("a sustained relationship creates a named, inspectable cue inside the café", async () => {
  const { run, elements } = await game();
  run(neighbouringGuests);
  run("renderRoomFeedback();renderGuestRelationships(customers[0])");
  assert.equal(elements.get("roomStory").hidden, false);
  assert.match(elements.get("roomStory").innerHTML, /Losing focus/);
  assert.match(elements.get("roomStory").innerHTML, /Noor/);
  assert.match(elements.get("roomStoryAnnouncement").textContent, /Ana/);
  assert.match(elements.get("guestRelationships").innerHTML, /Distracted by/);
  assert.match(elements.get("guestRelationships").innerHTML, /Ana/);
  run("focusRoomMoment()");
  assert.equal(run("selectedCustomer"), 0);
});

test("quiet tables record partial relief without claiming distraction has stopped", async () => {
  const { run, elements } = await game();
  run(neighbouringGuests);
  run("setQuietTable(0);renderRoomFeedback()");
  assert.equal(run('emergenceMoments.get("guest-0").chain.outcome'), "Distraction eased");
  assert.equal(run("neighbourRelief.get(0).before"), 2.5);
  assert(Math.abs(run("neighbourRelief.get(0).remaining") - 0.875) < 0.0001);
  assert.match(elements.get("roomStory").innerHTML, /Distraction eased/);
  assert.doesNotMatch(run('emergenceMoments.get("guest-0").text'), /stopped/);
  assert.equal(run('neighbourLinks().some(link=>link.kind==="annoy")'), true);
});

test("moving a party away links the observed cause, intervention and happy departure", async () => {
  const { run, elements } = await game();
  run(neighbouringGuests);
  run(`movePartyTo(customers[1].id,2);
    customers[0].happiness=85;recordOutcome(customers[0],'happy');renderEmergenceSummary();`);
  assert.equal(run('emergenceMoments.get("guest-0").kind'), "recovery");
  assert.match(run('emergenceMoments.get("guest-0").chain.cause'), /Ana/);
  assert.match(run('emergenceMoments.get("guest-0").chain.action'), /Moving Ana/);
  assert.equal(run('emergenceMoments.get("guest-0").chain.outcome'), "Left happy");
  assert.match(elements.get("emergenceMoments").innerHTML, /Moving Ana/);
  assert.match(elements.get("emergenceMoments").innerHTML, /Left happy/);
});

test("silencing one source does not hide distraction from another party", async () => {
  const { run } = await game();
  run(neighbouringGuests);
  run(`seatCustomer('social',{name:'Eli',drink:'latte'},2,{state:'drinking'});
    customers[2].x=180;customers[2].y=300;applyNeighborEffects(customers,.1);
    askPartyQuiet(customers[1].id);`);
  assert.equal(run("neighbourRelief.get(0).before"), 5);
  assert.equal(run("neighbourRelief.get(0).remaining"), 2.5);
  assert.equal(run('emergenceMoments.get("guest-0").chain.outcome'), "Distraction eased");
});

test("feedback records actual unhappy outcomes and never invents an unobserved improvement", async () => {
  const first = await game();
  first.run(neighbouringGuests);
  first.run(`setQuietTable(0);customers[0].happiness=35;recordOutcome(customers[0],'unhappy');`);
  assert.equal(first.run('emergenceMoments.get("guest-0").chain.outcome'), "Left unhappy");
  assert.equal(first.run('emergenceMoments.get("guest-0").tone'), "risk");
  const second = await game();
  second.run(`seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'drinking'});
    seatCustomer('social',{name:'Ana',drink:'latte'},1,{state:'drinking'});
    customers[0].x=100;customers[0].y=300;customers[1].x=220;customers[1].y=300;
    setQuietTable(0);`);
  assert.equal(second.run("neighbourRelief.size"), 0);
});

test("word-of-mouth UI uses real reputation changes and survives a saved shift", async () => {
  const first = await game();
  first.run(`arrivals.student=2;seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'drinking'});
    customers[0].happiness=85;leaveCustomer(customers[0]);openFocus('community');saveGame();`);
  assert.equal(first.run("cafe.rep.student"), 0.5);
  assert.match(first.elements.get("focusControls").innerHTML, /\+0.5/);
  assert.match(first.elements.get("focusControls").innerHTML, /2 at the door/);
  const second = await game({ saved: first.saved() });
  assert.equal(second.run("reputationAtOpening.student"), 0);
  second.run('openFocus("community");renderReputationSummary()');
  assert.match(second.elements.get("focusControls").innerHTML, /\+0.5/);
  assert.match(second.elements.get("reputationOutcome").innerHTML, /0.0 → 0.5/);
  const prior = second.elements.get("focusControls").innerHTML;
  second.run("cafe.rep.student=1;updateLiveStats()");
  assert.notEqual(
    second.elements.get("focusControls").innerHTML,
    prior,
    "live community focus updates as reputation changes"
  );
});

test("relationship arrows point from the loud table toward the affected guest", async () => {
  const { run } = await game();
  run(neighbouringGuests);
  assert.equal(run("relationshipCurve(neighbourLinks()[0]).start.x"), run("tablePositions[1].x"));
  assert.equal(run("relationshipCurve(neighbourLinks()[0]).end.x"), run("tablePositions[0].x"));
  const before = run("JSON.stringify([customers.map(c=>c.happiness),cafe.rep])");
  run("drawRelationshipLines(ctx,neighbourLinks());renderRoomFeedback();drawCustomers()");
  assert.equal(
    run("JSON.stringify([customers.map(c=>c.happiness),cafe.rep])"),
    before,
    "rendering changes no simulation outcomes"
  );
});

test("room notices freeze with paused simulation time and old checkpoints remain resumable", async () => {
  const first = await game({ reducedMotion: true });
  first.run(neighbouringGuests);
  first.run("paused=true;renderRoomFeedback()");
  const notice = first.elements.get("roomStory").innerHTML;
  first.run("gameLoop(90000)");
  assert.equal(first.elements.get("roomStory").innerHTML, notice);
  assert.equal(first.run("emergenceClock"), 2);
  first.run("saveGame()");
  const old = first.saved();
  delete old.activeShift.state.reputationAtOpening;
  const second = await game({ saved: old });
  assert.equal(second.run("running"), true);
  assert.equal(second.run('emergenceMoments.get("guest-0").chain.outcome'), "Losing focus");
  assert.equal(second.run("Number.isFinite(reputationAtOpening.student)"), true);
});

test("seated artwork draws one intact pose and selection encloses it in either direction", async () => {
  const { run, draws } = await game();
  run("seatCustomer('student',{name:'Guest',drink:'tea'},0,{state:'drinking'});");
  for (const mirrored of [false, true]) {
    run(`customers[0].x=tablePositions[0].x + (${mirrored} ? 30 : -30);`);
    assert.equal(run("seatedPose(customers[0]).mirrored"), mirrored);
    const bounds = JSON.parse(run("JSON.stringify(guestBounds(customers[0]))"));
    assert(run("customers[0].x") > bounds.left && run("customers[0].x") < bounds.right);
    assert.equal(
      run("guestAtPoint({inside:true,x:customers[0].x,y:guestBounds(customers[0]).top+10})?.id"),
      0
    );
    const geometry = JSON.parse(
      run(
        "JSON.stringify((()=>{const p=seatedPose(customers[0]);const g=seatedGeometry(p.name,p.height);return {width:g.width,height:g.height,anchorX:g.anchorX,anchorY:g.anchorY}})())"
      )
    );
    assert(geometry.width > 0 && geometry.height > 0);
    const before = draws.length;
    run(`drawSeatedCharacter('student',300,300,122,ctx,${mirrored});`);
    assert.equal(draws.length - before, 1, "no slicing or squashing standing limbs");
    const draw = draws.at(-1);
    assert(
      Math.abs(
        draw[6] / draw[7] -
          run("sceneAssets.studentSeated.crop[2]/sceneAssets.studentSeated.crop[3]")
      ) < 1e-9
    );
  }
});

test("staff artwork follows arrival and actual carried orders, with safe optional-art fallback", async () => {
  const { run } = await game();
  assert.equal(run("workerArtwork('barista',{kind:'clean',arrived:false},[])"), "barista");
  for (const sprite of ["barista", "barista2", "baristaKai", "manager"]) {
    for (const kind of ["clean", "repair", "order"]) {
      assert.equal(
        run(`workerArtwork('${sprite}',{kind:'${kind}',arrived:true},[])`),
        `${sprite}Work${kind}`
      );
    }
    assert.equal(run(`workerArtwork('${sprite}',null,[{drink:'tea'}])`), `${sprite}Workcarry`);
  }
  assert.equal(
    run("workerFacing({kind:'clean',arrived:true,task:{table:0}},{x:900,facing:1,moving:false})"),
    -1
  );
  assert.equal(
    run("workerFacing({kind:'clean',arrived:true,task:{table:0}},{x:900,facing:1,moving:true})"),
    1
  );
  run(`staff[0].scene={x:400,y:300,arrived:true,moving:true,facing:-1,walkDistance:25};
    staff[0].job={kind:'deliver',stage:'table',tickets:[{drink:'tea'},{drink:'latte'}]};
    drawTeamMember(staff[0],0,ctx);staff[0].scene.facing=1;drawTeamMember(staff[0],0,ctx);`);
  const fallback = await game({ missing: ["guests-seated.png", "staff-actions.png"] });
  assert.equal(fallback.run("running"), true);
  assert.equal(fallback.run("workerArtwork('barista',{kind:'clean',arrived:true},[])"), "barista");
  fallback.run(
    "drawSeatedCharacter('student',300,300,122,ctx,false);drawTeamMember(staff[0],0,ctx)"
  );
});

test("delivery starts at the exact visible tray cup for both facing directions", async () => {
  for (const facing of [-1, 1]) {
    const { run } = await game();
    run(`seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'waiting'});
      seatCustomer('social',{name:'Ana',drink:'latte'},0,{state:'waiting',seatIndex:1});
      tickets=customers.map(c=>({id:c.id,drink:c.drink,state:'staff-carried',price:5}));
      staff[0].scene={x:400,y:300,arrived:false,moving:true,facing:${facing},walkDistance:23};
      staff[0].job={kind:'deliver',stage:'table',table:0,tickets:[...tickets]};`);
    const expected = run("JSON.stringify(trayDrinkPosition(workerPresentation(staff[0],0),0,1,2))");
    run("serve(customers[1],staff[0])");
    assert.equal(run("JSON.stringify(actionEffects.at(-1).from)"), expected);
    assert.equal(run("actionEffects.at(-1).fromScale"), 0.4);
    assert.equal(run("tickets.length"), 1);
    assert.equal(
      run("workerCarriedTickets(staff[0],0).length"),
      1,
      "served cups leave the tray immediately"
    );
    assert.equal(run("customers[1].drinksServed"), 1);
    const revenue = run("sales");
    run("drawCafe();drawCustomers();serve(customers[1],staff[0])");
    assert.equal(run("sales"), revenue, "drawing and repeated serving never charge twice");
  }
});

test("manager handoffs capture the cup before removing its carried ticket", async () => {
  const { run } = await game();
  run(`seatCustomer('regular',{name:'Noor',drink:'tea'},0,{state:'waiting'});
    tickets=[{id:customers[0].id,drink:'tea',state:'carried',price:5}];
    managerActor.scene={x:500,y:400,arrived:true,moving:false,facing:-1};`);
  const expected = run(
    "JSON.stringify(trayDrinkPosition(workerPresentation(managerActor,-1),-1,0,1))"
  );
  run("serve(customers[0])");
  assert.equal(run("JSON.stringify(actionEffects[0].from)"), expected);
  assert.equal(run("tickets.length"), 0);
  const before = run("JSON.stringify(actionEffects)");
  run("paused=true;gameLoop(10000);drawActionEffects(ctx)");
  assert.equal(run("JSON.stringify(actionEffects)"), before);
});

test("handoff interpolation matches tray and tabletop sizes and supports older checkpoints", async () => {
  const { run } = await game();
  run("globalThis.handoff={from:{x:100,y:100},fromScale:.4}");
  assert.equal(run("servingDrinkPose(handoff,{x:200,y:200},0).scale"), 0.4);
  assert.equal(run("servingDrinkPose(handoff,{x:200,y:200},1).scale"), 0.62);
  assert.equal(run("servingDrinkPose(handoff,{x:200,y:200},0).x"), 100);
  assert.equal(run("servingDrinkPose(handoff,{x:200,y:200},1).x"), 200);
  assert.equal(run("servingDrinkPose({from:{x:100,y:100}},{x:200,y:200},.5).scale"), 0.62);
  const fallback = await game({ missing: ["staff-actions.png"] });
  assert.equal(fallback.run("trayDrinkPosition(workerPresentation(staff[0],0),0,0,1).scale"), 0.55);
  const reduced = await game({ reducedMotion: true });
  reduced.run(`seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'waiting'});
    tickets=[{id:customers[0].id,drink:'tea',state:'carried',price:5}];serve(customers[0]);`);
  assert.equal(
    reduced.run("customers[0].drinkPlacedAt"),
    0,
    "reduced motion places the cup immediately"
  );
});

test("sound controls preserve the simulation and mute survives saves and a new game", async () => {
  const first = await game({ withAudio: true });
  const simulation = first.run("JSON.stringify([cafe.music,cafe.budget,cafe.rep,stock,customers])");
  first.run("toggleAudio()");
  assert.equal(first.run("cafe.audioMuted"), true);
  assert.equal(
    first.run("JSON.stringify([cafe.music,cafe.budget,cafe.rep,stock,customers])"),
    simulation
  );
  assert(first.audioCalls.some((call) => call.name === "setMuted" && call.args[0] === true));
  const second = await game({ saved: first.saved(), withAudio: true });
  assert.equal(second.run("cafe.audioMuted"), true);
  second.run("running=false;startNewGame()");
  assert.equal(
    second.run("cafe.audioMuted"),
    true,
    "reset progression keeps the player's audio preference"
  );
  assert.equal(second.run("cafe.day"), 1);
});

test("simulation events trigger sound once and pause updates playback immediately", async () => {
  const { run, audioCalls, dispatch } = await game({ withAudio: true });
  await dispatch("document", "pointerdown");
  assert(audioCalls.some((call) => call.name === "unlock"));
  run(
    "seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'waiting'});takeOrder(customers[0]);takeOrder(customers[0]);startBrew()"
  );
  assert.equal(
    audioCalls.filter((call) => call.name === "play" && call.args[0] === "order").length,
    1
  );
  assert.equal(
    audioCalls.filter((call) => call.name === "play" && call.args[0] === "brew").length,
    1
  );
  run("togglePause()");
  const update = audioCalls.filter((call) => call.name === "update").at(-1);
  assert.equal(update.args[0].active, false);
  run("togglePause();syncCafeAudio()");
  assert.equal(audioCalls.filter((call) => call.name === "update").at(-1).args[0].active, true);
  await dispatch("window", "pagehide");
  assert.equal(audioCalls.filter((call) => call.name === "update").at(-1).args[0].active, false);
});

test("staff respond to a new order promptly and cross the room within a short service window", async () => {
  const { run } = await game();
  run("seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'waiting'});updateStaff(.05)");
  assert.equal(
    run("staff[0].job.kind"),
    "order",
    "no opening delay before noticing a waiting guest"
  );
  run("staff[0].scene={x:900,y:500,facing:-1,walkDistance:0};globalThis.walkSeconds=0;");
  run("while(walkSeconds<3.5 && !staff[0].scene.arrived){updateTeamMotion(.05);walkSeconds+=.05}");
  assert.equal(
    run("staff[0].scene.arrived"),
    true,
    "a cross-room trip finishes in under 3.5 simulation seconds"
  );
  assert.equal(run("staff[0].scene.moving"), false);
  assert.equal(run("staff[0].scene.walkWeight"), 0, "feet settle before the work pose starts");
  assert.equal(run("walkingPose(43,2,0).stride"), 0);
  assert.equal(run("walkingPose(43,2,0).bob"), 0);
});

test("walking draws masked legs without cutting either shoe into rectangular pieces", async () => {
  const { run, draws, paint } = await game();
  for (const name of [
    "student",
    "social",
    "regular",
    "regular2",
    "barista",
    "barista2",
    "baristaKai",
    "manager",
    "baristaWorkcarry",
    "barista2Workcarry",
    "managerWorkcarry"
  ]) {
    const before = draws.length;
    paint.length = 0;
    run(`drawCharacter('${name}',300,300,114,ctx,{walking:true,distance:33})`);
    const legs = draws.slice(before, before + 2);
    const width = run(`sceneAssets.${name}.image.width`);
    assert.equal(legs.length, 2);
    assert.equal(legs[0][0], 0);
    assert.equal(legs[1][0], 0);
    assert.equal(legs[0][2], width);
    assert.equal(legs[1][2], width, "the full shoe is kept in its leg mask");
    assert.equal(paint[0].image, run(`sceneAssets.${name}.walkLayers.layers[0]`));
    assert.equal(paint[1].image, run(`sceneAssets.${name}.walkLayers.layers[1]`));
  }
});

test("leg boundaries follow the trousers and keep off-centre shoes on the correct side", async () => {
  const { run } = await game();
  for (const [name, x, y, side] of [
    ["student", 925, 1860, -1],
    ["student", 970, 1855, 1],
    ["social", 975, 1855, -1],
    ["social", 1040, 1855, 1],
    ["regular", 1000, 1900, -1],
    ["regular", 1070, 1900, 1]
  ]) {
    assert.equal(
      run(`(()=>{const asset=sceneAssets['${name}'];const crop={student:[604,134,603,1775],social:[659,151,558,1740],regular:[787,106,489,1836]}['${name}'];
      const y=(${y}-crop[1])/crop[3],x=(${x}-crop[0])/crop[2];const points=asset.walkBoundary;
      const i=points.findIndex(p=>p[1]>=y);const a=points[Math.max(0,i-1)],b=points[i];
      const boundary=a[0]+(b[0]-a[0])*(y-a[1])/(b[1]-a[1]);return x<boundary?-1:1;})()`),
      side,
      `${name}: shoe point belongs to its own leg`
    );
  }
  for (const name of ["student", "social", "regular", "regular2", "manager"])
    assert(run(`sceneAssets.${name}.walkLayers.seam<.63`), "movement begins at the upper legs");
});

test("cup sounds follow the visual arrival at slow pace and survive a mid-handoff pause", async () => {
  const { run, audioCalls } = await game({ withAudio: true });
  run(`gameSpeed=.65;seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'waiting'});
    tickets=[{id:customers[0].id,drink:'tea',state:'carried',price:5}];serve(customers[0]);`);
  const clinks = () =>
    audioCalls.filter((call) => call.name === "play" && call.args[0] === "cup").length;
  assert.equal(clinks(), 0, "no premature clink when the cup leaves the tray");
  run("emergenceClock=.47;updateActionEffects()");
  assert.equal(clinks(), 0);
  run("paused=true;gameLoop(10000)");
  assert.equal(clinks(), 0, "pause cannot advance a queued clink");
  run("paused=false;emergenceClock=.48;updateActionEffects();updateActionEffects()");
  assert.equal(clinks(), 1, "exactly one clink when the cup reaches the table");
  assert.equal(run("actionEffects.length"), 0);
});

test("four-person guests use opposing front and rear poses while two-person seats keep their side views", async () => {
  const { run } = await game();
  for (let seat = 0; seat < 4; seat++) {
    run(`seatCustomer('student',{name:'Noor',drink:'tea'},0,{seatIndex:${seat},state:'drinking'});
      customers.at(-1).x=customers.at(-1).targetX;customers.at(-1).y=customers.at(-1).targetY;`);
    assert.equal(run(`seatedPose(customers[${seat}]).view`), "table");
    assert.equal(run(`seatedPose(customers[${seat}]).name.endsWith('Back')`), seat >= 2);
    assert.equal(
      run(
        `(()=>{const p=seatedPose(customers[${seat}]);return seatedGeometry(p.name,p.height,p.view).asset.file})()`
      ),
      "guests-seated-table.png"
    );
    assert.equal(
      run(
        `(()=>{const c=customers[${seat}],b=guestBounds(c);return guestAtPoint({inside:true,x:c.x,y:b.top+12})?.id})()`
      ),
      seat
    );
  }
  run("seatCustomer('social',{name:'Ana',drink:'latte'},1,{seatIndex:0,state:'drinking'})");
  assert.equal(run("seatedPose(customers[4]).view"), "side");
  assert.equal(
    run(
      "(()=>{const p=seatedPose(customers[4]);return seatedGeometry(p.name,p.height,p.view).asset.file})()"
    ),
    "guests-seated.png"
  );
  run("drawCafe();drawCustomers()");
  const fallback = await game({ missing: ["guests-seated-table.png"] });
  assert.equal(fallback.run("running"), true);
  fallback.run(
    "seatCustomer('student',{name:'Noor',drink:'tea'},0,{state:'drinking'});drawCafe();drawCustomers();guestBounds(customers[0])"
  );
});

test("missing occupied-seat artwork retains the layered chair fallback", async () => {
  const { run, paint } = await game({ missing: ["occupied-seats.png"] });
  run(`cafe.tables=1;for(let i=0;i<4;i++){
    const c=seatCustomer('social',{name:'Guest',drink:'tea'},0,{seatIndex:i,state:'drinking'});
    c.x=c.targetX;c.y=c.targetY;
  }`);
  paint.length = 0;
  run("drawCafe()");
  const chair = run("sceneAssets.chairBack.image");
  const body = run("sceneAssets.socialBackTableSeated.image");
  const chairs = paint.flatMap((item, i) => (item.image === chair ? [i] : []));
  const bodies = paint.flatMap((item, i) => (item.image === body ? [i] : []));
  assert.equal(chairs.length, 4, "each near chair has a base and an occluding wooden back");
  assert.equal(bodies.length, 2);
  assert(chairs[1] < bodies[0], "both cushions are behind the guests");
  assert(bodies[1] < chairs[2], "wooden backs are in front of the guests");
  assert(
    paint.slice(bodies[1], chairs[3]).some((item) => item.kind === "clip"),
    "front overlay excludes the cushion"
  );
  assert.equal(
    run("Object.values(sceneAssets).some(asset=>asset.tint)"),
    false,
    "Kai has no painted blue overlay"
  );
});

test("failed shifts do not raise targets or introduce specialist weather before the first win", async () => {
  const { run } = await game({ autoStart: false });
  const initial = run("JSON.stringify(buildDailyMission())");
  run("cafe.day=12;cafe.trend={day:12,id:'rain'}");
  assert.equal(run("JSON.stringify(buildDailyMission())"), initial);
  assert.equal(run("getTrend().id"), "ordinary");
  await run("startDay()");
  run("sales=0;endDay()");
  assert.equal(run("cafe.successfulShifts"), 0);
  assert.equal(run("buildDailyMission().sales"), 20);
  run("cafe.successfulShifts=3;cafe.unlocked=1");
  assert(
    run("buildDailyMission().sales") > 20,
    "successful progress still introduces harder goals"
  );
});

test("ready drinks take priority and pickup includes newly brewed cups without stealing another worker's order", async () => {
  const { run } = await game();
  run(`for(let i=0;i<3;i++)seatCustomer('regular',{name:'Guest',drink:'tea'},0,{state:'waiting',seatIndex:i});
    tickets=[{id:customers[0].id,drink:'tea',state:'ready',price:5}];
    staff[0].job=chooseStaffJob(staff[0]);`);
  assert.equal(run("staff[0].job.kind"), "deliver", "ready cups cannot be starved by new orders");
  run(`tickets.push({id:customers[1].id,drink:'tea',state:'ready',price:5},{id:customers[2].id,drink:'tea',state:'ready',price:5});
    staff.push({name:'Rue',job:{kind:'deliver',tickets:[tickets[2]]}});
    const target=teamDestination(staff[0],0);
    staff[0].scene={...target,arrived:true,destination:target.x+':'+target.y};
    updateStaffJob(staff[0],1);`);
  assert.equal(run("staff[0].job.tickets.length"), 2);
  assert.equal(run("tickets[1].state"), "staff-carried");
  assert.equal(run("tickets[2].state"), "ready", "a different worker's reservation is preserved");
});

test("served guests check out at normal closing once and their revenue is not counted twice", async () => {
  const { run } = await game();
  run(`for(let i=0;i<3;i++)seatCustomer('regular',{name:'Guest',drink:'tea'},0,{state:'drinking',seatIndex:i,happiness:90,drinksServed:1});
    sales=20;timeLeft=0;endDay();`);
  assert.equal(run("outcomes.happy"), 3);
  assert.equal(run("completedVisits"), 3);
  assert.equal(run("sales"), 20);
  assert.equal(run("cafe.successfulShifts"), 1);
  run("endDay()");
  assert.equal(run("cafe.successfulShifts"), 1);
  assert.equal(run("completedVisits"), 3);
  const early = await game();
  early.run(
    "seatCustomer('regular',{name:'Guest',drink:'tea'},0,{state:'drinking',happiness:90,drinksServed:1});endDay()"
  );
  assert.equal(early.run("completedVisits"), 0, "closing early cannot farm successful visits");
});

test("one starting barista can win ordinary first shifts across varied arrival patterns", async () => {
  let wins = 0;
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 42, 100]) {
    const { run } = await game({ seed });
    run(`gameSpeed=1;
      for(let frame=1;frame<=1202 && running;frame++){
        for(const party of [...waitingParties]){
          const table=availableTables(party.size)[0];
          if(table!=null)seatWaiting(party.id,table);
        }
        const problem=problems.find(p=>!p.assigned);
        if(problem && !managerTask)handleProblem(problem.id);
        if(!managerTask){
          if(stock.cups<3)restock('cups');else if(stock.milk<2)restock('milk');
        }
        if(frame%40===0 && roomNoise()>7){
          const loud=customers.find(c=>c.type==='social' && isSeated(c) && !c.quietFor);
          if(loud)askPartyQuiet(loud.id);
        }
        gameLoop(frame*50);
      }`);
    assert.equal(run("running"), false);
    assert.equal(run("staff.length"), 1, "no extra hires or upgrades are required");
    if (run("cafe.successfulShifts") > 0) wins++;
  }
  assert(
    wins >= 9,
    `${wins}/12 first shifts won with simple seating, supplies and problem handling`
  );
});

test("rear-facing guests use one intact seated illustration grounded to the chair floor", async () => {
  const { run, paint } = await game();
  run(`cafe.tables=1;for(let i=0;i<4;i++){
    const c=seatCustomer('social',{name:'Guest',drink:'tea'},0,{seatIndex:i,state:'drinking'});
    c.x=c.targetX;c.y=c.targetY;
  }`);
  for (const seat of [2, 3]) {
    const geometry = JSON.parse(
      run(
        `JSON.stringify((()=>{const g=occupiedSeatGeometry(customers[${seat}]);return {top:g.top,height:g.height,floor:g.floor,width:g.width,aspect:g.asset.crop[2]/g.asset.crop[3]}})())`
      )
    );
    assert(
      Math.abs(geometry.top + geometry.height - geometry.floor) < 1e-9,
      "the illustration reaches the chair's floor line"
    );
    assert(
      Math.abs(geometry.width / geometry.height - geometry.aspect) < 1e-9,
      "the person and chair keep their original proportions"
    );
    assert.equal(run(`occupiedSeatAt(0,${seat})`), true);
    const body = run("sceneAssets.socialOccupied.image");
    paint.length = 0;
    run(`drawCustomerBody(customers[${seat}],ctx)`);
    assert.equal(
      paint.filter((item) => item.image === body).length,
      1,
      "one complete illustration, without separate leg segments"
    );
  }
  paint.length = 0;
  run("drawCafe()");
  const empty = run("sceneAssets.chairBack.image");
  assert.equal(
    paint.filter((item) => item.image === empty).length,
    0,
    "occupied seats cannot paint a second chair over the guest"
  );
  assert.equal(
    run("occupiedSeatGeometry(customers[0])"),
    null,
    "far-side poses stay separate from the tabletop"
  );
  run("seatCustomer('student',{name:'Noor',drink:'tea'},1,{seatIndex:0,state:'drinking'})");
  assert.equal(
    run("occupiedSeatGeometry(customers[4])"),
    null,
    "two-person seating keeps its existing artwork"
  );
});

test("workers cross paths without touching and all reach their destinations", async () => {
  const { run } = await game();
  run(`cafe.tables=0;customers=[];
    managerActor={scene:{x:850,y:490},goal:{x:850,y:490}};
    staff=[
      {speed:1,scene:{x:380,y:340},goal:{x:700,y:340}},
      {speed:1,scene:{x:700,y:340},goal:{x:380,y:340}},
      {speed:1,scene:{x:540,y:280},goal:{x:540,y:470}}
    ];
    teamDestination=(member)=>member.goal;
    globalThis.closestWorkers=Infinity;
    for(let frame=0;frame<240;frame++) {
      updateTeamMotion(.05);
      for(let i=0;i<staff.length;i++)for(let j=i+1;j<staff.length;j++) {
        closestWorkers=Math.min(closestWorkers,Math.hypot(staff[i].scene.x-staff[j].scene.x,staff[i].scene.y-staff[j].scene.y));
      }
    }`);
  assert(run("closestWorkers") >= 29.99, "workers keep space while crossing");
  assert.equal(run("staff.every(m=>m.scene.arrived)"), true, "no worker gets stuck yielding");
});

test("walking keeps feet clear of furniture, counter, plants and record cabinet", async () => {
  const { run } = await game();
  run(`cafe.tables=6;customers=[];staff=[{speed:1,scene:{x:890,y:340}}];
    managerActor={scene:{x:890,y:490}};
    globalThis.blockedSteps=0;
    for(let table=0;table<6;table++) {
      staff[0].job={kind:'clean',table,stage:'table'};
      for(let frame=0;frame<400;frame++) {
        updateTeamMotion(.05);
        if(!navigationFloor().open(staff[0].scene))blockedSteps++;
        if(staff[0].scene.arrived)break;
      }
      if(!staff[0].scene.arrived)throw Error('Could not reach table '+table);
    }`);
  assert.equal(run("blockedSteps"), 0);
  assert.equal(run("navigationFloor().open({x:925,y:265})"), false, "record cabinet is solid");
  assert.equal(run("navigationFloor().open({x:600,y:215})"), false, "counter is solid");
  assert.equal(run("navigationFloor().open({x:755,y:235})"), false, "entrance plant is solid");
});

test("workers separate after loading an overlapping position and cannot tunnel at a large time step", async () => {
  const { run } = await game();
  run(`cafe.tables=0;customers=[];managerActor={scene:{x:850,y:490},goal:{x:850,y:490}};
    staff=[{speed:1,scene:{x:400,y:350},goal:{x:650,y:350}},
      {speed:1,scene:{x:400,y:350},goal:{x:400,y:450}}];
    teamDestination=(member)=>member.goal;
    for(let frame=0;frame<100;frame++)updateTeamMotion(.05);`);
  assert.equal(run("staff.every(m=>m.scene.arrived)"), true);
  run(`staff=[{speed:1,scene:{x:400,y:350},goal:{x:650,y:350}},
    {speed:1,scene:{x:520,y:350},goal:{x:520,y:350}}];updateTeamMotion(1);`);
  assert(
    run("Math.hypot(staff[0].scene.x-staff[1].scene.x,staff[0].scene.y-staff[1].scene.y)") >= 29.99
  );
});

test("guests go around a stopped worker and entry parties file in separately", async () => {
  const { run } = await game();
  run(`cafe.tables=0;customers=[];
    staff=[{scene:{x:500,y:350}}];managerActor={scene:{x:850,y:490}};
    seatCustomer('student',{name:'Walker',drink:'tea'},0);
    customers[0].x=400;customers[0].y=326;
    globalThis.closestGuest=Infinity;globalThis.guestArrived=false;
    for(let frame=0;frame<240;frame++) {
      guestArrived=moveGuestTo(customers[0],{x:650,y:326},.05,110);
      closestGuest=Math.min(closestGuest,Math.hypot(customers[0].x-500,customers[0].y+24-350));
      if(guestArrived)break;
    }`);
  assert(run("closestGuest") >= 29.99);
  assert.equal(run("guestArrived"), true, "the guest passes the worker instead of waiting forever");
  run(`customers=[];staff=[];
    for(let i=0;i<4;i++)seatCustomer('social',{name:'Guest '+i,drink:'tea'},0);
    globalThis.arrivedGuests=new Set();
    for(let frame=0;frame<400;frame++)for(let i=0;i<customers.length;i++) {
      if(arrivedGuests.has(i))continue;
      if(moveGuestTo(customers[i],{x:350+i*60,y:400},.05,110))arrivedGuests.add(i);
    }`);
  assert.equal(run("arrivedGuests.size"), 4, "guests sharing the door can all enter");
  assert.equal(
    run(
      `customers.every((a,i)=>customers.slice(i+1).every(b=>Math.hypot(a.x-b.x,a.y-b.y)>=29.99))`
    ),
    true
  );
});

test("three workers can collect drinks at the same counter and finish their deliveries", async () => {
  const { run } = await game();
  run(`staff=[
    {name:'Juno',speed:1.3,energy:100,rest:0,cd:0,role:'floor'},
    {name:'Rue',speed:1.1,energy:100,rest:0,cd:0,role:'floor'},
    {name:'Kai',speed:1.1,energy:100,rest:0,cd:0,role:'floor'}
  ];
  for(let table=0;table<3;table++) {
    const c=seatCustomer('regular',{name:'Guest '+table,drink:'tea'},table,{state:'waiting'});
    c.x=c.targetX;c.y=c.targetY;
    tickets.push({id:c.id,drink:'tea',state:'ready',price:5});
  }
  globalThis.counterSpacing=Infinity;
  for(let frame=0;frame<400 && tickets.length;frame++) {
    updateTeamMotion(.05);updateStaff(.05);
    for(let i=0;i<staff.length;i++)for(let j=i+1;j<staff.length;j++)
      counterSpacing=Math.min(counterSpacing,Math.hypot(staff[i].scene.x-staff[j].scene.x,staff[i].scene.y-staff[j].scene.y));
  }`);
  assert(run("counterSpacing") >= 29.99, "counter pickup positions stay separate");
  assert.equal(run("customers.filter(c=>c.state==='drinking').length"), 3);
  assert.equal(run("tickets.length"), 0, "all reserved drinks are delivered");
});

test("a nearby character cannot trap a worker between its feet and the first grid point", async () => {
  const { run } = await game();
  run(`cafe.tables=0;customers=[];
    managerActor={scene:{x:850,y:490},goal:{x:850,y:490}};
    staff=[{speed:1,scene:{x:439.56,y:255.71},goal:{x:315,y:280}},
      {speed:1,scene:{x:424.02,y:230.05},goal:{x:424.02,y:230.05}}];
    teamDestination=member=>member.goal;
    globalThis.gridSpacing=Infinity;
    for(let frame=0;frame<160;frame++) {
      updateTeamMotion(.05);
      gridSpacing=Math.min(gridSpacing,Math.hypot(staff[0].scene.x-staff[1].scene.x,staff[0].scene.y-staff[1].scene.y));
    }`);
  assert.equal(run("staff[0].scene.arrived"), true);
  assert(run("gridSpacing") >= 29.99);
});

test("the full team starts on separate floor positions in a fully furnished café", async () => {
  const { run } = await game();
  run(
    `cafe.tables=6;customers=[];managerActor={};staff=[0,1,2].map(i=>({name:'Worker '+i,speed:1,role:'floor'}));updateTeamMotion(.01)`
  );
  assert.equal(run("[...staff,managerActor].every(m=>navigationFloor().open(m.scene))"), true);
  assert.equal(
    run(
      `(()=>{const people=[...staff,managerActor];return people.every((a,i)=>people.slice(i+1).every(b=>Math.hypot(a.scene.x-b.scene.x,a.scene.y-b.scene.y)>=29.99))})()`
    ),
    true
  );
});

test("moving a seated party lets guests leave their old chairs before entering the new ones", async () => {
  const { run } = await game();
  run(`staff=[];managerActor={scene:{x:890,y:340}};
    const c=seatCustomer('regular',{name:'Mover',drink:'tea'},0,{state:'waiting'});
    c.x=c.targetX;c.y=c.targetY;movePartyTo(c.id,1);
    globalThis.movedGuest=false;
    for(let frame=0;frame<400;frame++) {
      movedGuest=moveGuestTo(c,{x:c.targetX,y:c.targetY},.05,110);
      if(movedGuest)break;
    }`);
  assert.equal(run("movedGuest"), true);
  assert.equal(run("customers[0].table"), 1);
});

test("board categories show one task list and close on outside press or Escape", async () => {
  const { run, elements, dispatch } = await game();
  run("toggleSceneDrawer('attention');setBoardFilter('requests')");
  assert.equal(elements.get("boardWaitingSection").hidden, true);
  assert.equal(elements.get("boardRequestsSection").hidden, false);
  assert.equal(elements.get("boardProblemsSection").hidden, true);
  assert.equal(elements.get("boardBookingsSection").hidden, true);
  await dispatch("document", "pointerdown", { target: { closest: () => ({}) } });
  assert.equal(
    elements.get("attentionDrawer").hidden,
    false,
    "clicking inside keeps the list usable"
  );
  await dispatch("document", "pointerdown", { target: { closest: () => null } });
  assert.equal(elements.get("attentionDrawer").hidden, true);
  run("toggleSceneDrawer('attention')");
  await dispatch("document", "keydown", { key: "Escape", preventDefault() {} });
  assert.equal(
    elements.get("attentionDrawer").hidden,
    true,
    "Escape also works with no selected item"
  );
});

test("seating finishes in the room and expired parties clear the seating prompt", async () => {
  const { run, elements } = await game();
  run(`waitingParties=[{id:91,who:{name:'Noor',drink:'tea'},size:2,type:'regular',wait:12}];
    toggleSceneDrawer('attention');openFocus('waiting',91)`);
  assert.equal(elements.get("attentionDrawer").hidden, true);
  assert.equal(elements.get("seatingPrompt").hidden, false);
  run("seatWaiting(91,0)");
  assert.equal(run("customers.length"), 2);
  assert.equal(run("focus.kind"), "none");
  assert.equal(elements.get("seatingPrompt").hidden, true);
  assert.equal(elements.get("sceneActionPanel").hidden, true);
  run(
    `waitingParties=[{id:92,who:{name:'Ben'},size:1,type:'regular',wait:1}];openFocus('waiting',92);updateWaiting(2)`
  );
  assert.equal(run("focus.kind"), "none");
  assert.equal(elements.get("seatingPrompt").hidden, true);
});

test("painted room upgrades appear only after purchase and missing optional art keeps the game usable", async () => {
  const { run, paint } = await game();
  paint.length = 0;
  run("cafe.wifi=0;cafe.sound=0;drawRoomUpgrades(ctx)");
  assert.equal(paint.filter((p) => p.kind === "image").length, 0);
  run("cafe.wifi=1;cafe.sound=2;drawRoomUpgrades(ctx)");
  assert(paint.some((p) => p.image === run("sceneAssets.wifiUpgrade.image")));
  assert(paint.some((p) => p.image === run("sceneAssets.soundUpgrade.image")));
  const missing = await game({ missing: ["room-wifi-router.png", "room-acoustic-panel.png"] });
  assert.equal(missing.run("running"), true);
  missing.run("cafe.wifi=1;cafe.sound=1;drawRoomUpgrades(ctx)");
});

test("page and generated supply artwork point to existing project files", async () => {
  const { run, elements } = await game({ autoStart: false });
  run("renderSpecialCards()");
  const html =
    fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8") +
    elements.get("specialCards").innerHTML +
    run("supplyMarkup(true)");
  const references = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map((m) => m[1]);
  for (const ref of references) {
    if (/^(https?:|data:)/.test(ref)) continue;
    assert(fs.existsSync(path.join(__dirname, "..", ref)), `page asset exists: ${ref}`);
  }
  const record = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "assets", "artwork.json"), "utf8")
  );
  for (const asset of record.assets)
    assert(
      fs.existsSync(path.join(__dirname, "..", "assets", asset.file)),
      `documented artwork exists: ${asset.file}`
    );
});

test("installed room upgrades fit the wall and rest on the counter without covering other equipment", async () => {
  const { run, paint, draws } = await game();
  for (let level = 1; level <= 3; level++) {
    paint.length = 0;
    const start = draws.length;
    run(`cafe.sound=${level};cafe.wifi=1;drawRoomUpgrades(ctx)`);
    const images = paint.filter((p) => p.kind === "image");
    const calls = draws.slice(start);
    const panels = calls.filter(
      (_, i) => images[i].image === run("sceneAssets.soundUpgrade.image")
    );
    assert.equal(panels.length, level, "one installed panel per sound level");
    for (const d of panels) {
      assert(d[4] >= 210 && d[4] + d[6] <= 280, "panels sit between the day label and the plant");
      assert(d[5] >= 4 && d[5] + d[7] <= 45, "panels fit above the wall trim");
    }
    const router = calls[images.findIndex((p) => p.image === run("sceneAssets.wifiUpgrade.image"))];
    assert(router[4] >= 600 && router[4] + router[6] < 645, "router clears the pastry cabinet");
    assert(Math.abs(router[5] + router[7] - 184) < 0.001, "router rests on the counter surface");
  }
});
