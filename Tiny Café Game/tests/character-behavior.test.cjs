const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');

async function game({ missing = [], reducedMotion = false, saved = null, autoStart = true } = {}) {
  const draws = [], elements = new Map();
  let persisted = saved;
  let randomSeed = 42;
  const seededMath = Object.create(Math);
  seededMath.random = () => ((randomSeed = (Math.imul(1664525, randomSeed) + 1013904223) >>> 0) / 4294967296);
  const context = new Proxy({
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: text => ({ width: String(text).length * 7 }),
    drawImage: (image, ...args) => {
      assert(image.width > 0, 'drawing a loaded image or fallback');
      assert(args.every(Number.isFinite), 'finite drawing coordinates');
      draws.push(args);
    }
  }, { get: (target, key) => target[key] || (() => {}) });
  const element = () => ({
    width: 1000, height: 542, clientWidth: 1000, clientHeight: 542,
    offsetWidth: 1000, offsetHeight: 542, clientLeft: 0, clientTop: 0,
    dataset: {}, style: { setProperty() {} }, value: 0, textContent: '', innerHTML: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, focus() {}, scrollIntoView() {}, showModal() { this.open = true; }, close() { this.open = false; },
    children: [], prepend() {}, appendChild() {}, remove() {}, querySelectorAll: () => [], getContext: () => context,
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 1000, height: 542 })
  });
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  class Image {
    width = 2048; height = 2048; naturalWidth = 2048; complete = true;
    set src(value) { queueMicrotask(() => missing.some(name => value.endsWith(name)) ? this.onerror() : this.onload()); }
  }
  const sandbox = {
    console: { warn() {}, log() {} }, Image, Math: seededMath,
    document: { getElementById: get, querySelector: get, querySelectorAll: () => [], createElement: element, addEventListener() {} },
    window: { devicePixelRatio: 1, matchMedia: () => ({ matches: reducedMotion }), addEventListener() {}, scrollTo() {} },
    localStorage: { getItem: () => persisted == null ? null : JSON.stringify(persisted), setItem(key, value) { persisted = JSON.parse(value); } },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setTimeout: () => 1,
    performance: { now: () => 0 }
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  const run = code => vm.runInContext(code, sandbox);
  await run('assetsReady');
  if (autoStart) await run('startDay()');
  return { run, draws, elements, saved: () => persisted };
}

const step = `updateTeamMotion(0.05); updateStaff(0.05);`;

test('missing portraits get drawable fallbacks and do not block the day', async () => {
  const { run } = await game({ missing: ['student.png', 'student-back.png', 'Barista1.png', 'barista2.png', 'Manager.png'] });
  assert.equal(run('running'), true);
  assert.equal(run('failedAssets.length'), 0);
  assert.equal(run('sceneAssets.student.fallback'), true);
  assert.equal(run('sceneAssets.baristaKai.fallback'), true);
  run('drawCafe(); drawShopBaristas();');
});

test('missing essential room art blocks opening with a useful message', async () => {
  const { run, elements } = await game({ missing: ['scene.png'] });
  assert.equal(run('running'), false);
  assert.match(elements.get('message').textContent, /scene.png/);
});

test('named staff identities survive old saves and hiring previews follow the next employee', async () => {
  const { run, elements } = await game();
  assert.equal(run('staffSprite({name:"Juno"})'), 'barista');
  assert.equal(run('staffSprite({name:"Rue"})'), 'barista2');
  assert.equal(run('staffSprite({name:"Kai"})'), 'baristaKai');
  run('updateSetup()');
  assert.equal(elements.get('shopBaristaName').textContent, 'Hire Rue');
  run('hireStaff()');
  assert.equal(elements.get('shopBaristaName').textContent, 'Hire Kai');
  run('hireStaff()');
  assert.equal(elements.get('shopBaristaName').textContent, 'Team complete');
});

test('staff reserve orders, walk before taking them, and route around furniture', async () => {
  const { run } = await game();
  run(`staff = [{name:'Juno',speed:1,energy:100,rest:0,cd:0,role:'floor'}, {name:'Rue',speed:1,energy:100,rest:0,cd:0,role:'floor'}];
    seatCustomer('student',{name:'Guest',drink:'tea'},0,{state:'waiting'});
    updateStaff(0.05);`);
  assert.equal(run('tickets.length'), 0, 'ordering waits until arrival');
  assert.equal(run('staff.filter(m=>m.job?.kind === "order").length'), 1, 'one claim per guest');
  run(`for(let frame=0; frame<350 && !tickets.length; frame++){ ${step} }`);
  assert.equal(run('tickets.length'), 1);
  assert.equal(run('staff[0].scene.arrived'), true);
  assert.equal(run(`staffWalkPath({x:890,y:340},tableServicePoint(0)).every(p =>
    !tablePositions.slice(0,cafe.tables).map(tableFootprint).some(b=>p.x>b.left && p.x<b.right && p.y>b.top && p.y<b.bottom))`), true);
});

test('drinks travel with staff; interruptions return them to the counter', async () => {
  const { run } = await game();
  run(`staff[0].cd=0;
    seatCustomer('regular',{name:'Guest',drink:'tea'},0,{state:'waiting'});
    tickets=[{id:customers[0].id,drink:'tea',state:'ready',price:5}];
    updateStaff(0.05);
    for(let frame=0; frame<300 && tickets[0]?.state!=='staff-carried'; frame++){ ${step} }`);
  assert.equal(run('tickets[0].state'), 'staff-carried');
  assert.equal(run('customers[0].state'), 'waiting', 'collection does not serve remotely');
  assert.equal(run('nextServiceTicket("ready")'), undefined, 'manager cannot pick up staff drinks');
  run('staff[0].energy=90; restStaff(0)');
  assert.equal(run('tickets[0].state'), 'ready');
  assert.equal(run('staff[0].job'), null);
});

test('delivery follows a moved guest and serves exactly once', async () => {
  const { run } = await game();
  run(`staff[0].cd=0;
    seatCustomer('regular',{name:'Guest',drink:'tea'},0,{state:'waiting'});
    tickets=[{id:customers[0].id,drink:'tea',state:'ready',price:5}];
    updateStaff(0.05);
    for(let frame=0; frame<300 && tickets[0]?.state!=='staff-carried'; frame++){ ${step} }
    movePartyTo(customers[0].id,1);
    for(let frame=0; frame<500 && tickets.length; frame++){ ${step} }`);
  assert.equal(run('customers[0].state'), 'drinking');
  assert.equal(run('customers[0].drinksServed'), 1);
  assert.equal(run('tickets.length'), 0);
  run(`for(let frame=0; frame<80; frame++){ ${step} }`);
  assert.equal(run('customers[0].drinksServed'), 1);
});

test('repair work waits for arrival; zero time freezes motion', async () => {
  const { run } = await game();
  run(`staff[0].scene={x:900,y:500,moving:false,arrived:true,facing:1};
    problems=[{id:99,kind:'spill',table:0}]; handleProblem(99,true);
    updateTeamMotion(0.05); updateOperations(0.05);`);
  assert.equal(run('staff[0].assignment.time'), 7);
  const before = run('JSON.stringify(staff[0].scene)');
  run('updateTeamMotion(0); updateStaff(0);');
  assert.equal(run('JSON.stringify(staff[0].scene)'), before);
  run('for(let frame=0; frame<500 && staff[0].assignment; frame++){updateTeamMotion(0.05);updateOperations(0.05);}');
  assert.equal(run('problems.some(p=>p.id===99)'), false);
});

test('seated animation and selection use the same pose, with reduced motion respected', async () => {
  const { run } = await game();
  run(`seatCustomer('social',{name:'Guest',drink:'latte'},0,{state:'drinking',timer:6});
    customers[0].x=customers[0].targetX; customers[0].y=customers[0].targetY;`);
  const pose = run('JSON.stringify(seatedMotion(customers[0]))');
  run('emergenceClock+=0.4');
  assert.notEqual(run('JSON.stringify(seatedMotion(customers[0]))'), pose);
  assert.equal(run(`(()=>{const b=guestBounds(customers[0]);return guestAtPoint({inside:true,x:customers[0].x,y:b.top+12})?.id})()`), 0);
  assert.equal(run('guestAtPoint({inside:true,x:5,y:5})'), undefined);
  run('drawCafe();drawCustomers();drawDraggedParty();');
  const reduced = await game({ reducedMotion: true });
  assert.equal(reduced.run('JSON.stringify(seatedMotion({state:"drinking",type:"social",id:1,timer:6}))'), '{}');
});

test('fully furnished cafés have reachable service points for every table', async () => {
  const { run } = await game();
  run('cafe.tables=6');
  for (let layout = 0; layout < 5; layout++) {
    run('tablePositions=createTableLayout()');
    for (let table = 0; table < 6; table++) {
      const distance = run(`(()=>{const target=tableServicePoint(${table});const route=staffWalkPath({x:890,y:340},target);const end=route.at(-1);return Math.hypot(end.x-target.x,end.y-target.y)})()`);
      assert(distance < 35, `table ${table + 1} can be served from a nearby aisle (${distance}px)`);
    }
  }
});

test('a complete day with three employees runs through service and closing', async () => {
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
  assert.equal(run('running'), false);
  assert(run('Object.values(customerSpending).reduce((n,s)=>n+s.served,0)') > 0, 'staff completed service');
});


test('old saves get entry wages; pay is reserved once and expenses respect the remaining cash', async () => {
  const { run, saved } = await game();
  assert.equal(run('staffWage(cafe.staff[0])'), 4);
  assert.equal(run('cafe.budget'), 146);
  assert.equal(saved().budget, 146, 'reservation persists before service');
  await run('startDay()');
  assert.equal(run('cafe.budget'), 146, 'double opening cannot double charge');
  run('sales=20;endDay()');
  assert.equal(run('cafe.budget'), 166, 'closing adds earnings without deducting wages twice');
  run('endDay()');
  assert.equal(run('cafe.budget'), 166, 'double closing is harmless');
});

test('raises require four complete worked shifts, are automatic and capped', async () => {
  const { run, elements } = await game({ autoStart: false });
  run('cafe.staff[0].shifts=3');
  await run('startDay()');
  assert.equal(run('shiftPayroll[0].wage'), 4);
  run('timeLeft=0;sales=20;endDay()');
  assert.equal(run('staffWage(cafe.staff[0])'), 5);
  assert.match(elements.get('payrollReceipt').innerHTML, /Juno: \$5/);
  assert.match(elements.get('payrollReceipt').innerHTML, /Shift profit/);
  await run('startDay()');
  assert.equal(run('shiftPayroll[0].wage'), 5);
  run('endDay()');
  assert.equal(run('cafe.staff[0].shifts'), 4, 'early closing earns no experience');
  run('cafe.staff[0].shifts=400');
  assert.equal(run('staffWage(cafe.staff[0])'), 7);
});

test('unaffordable payroll blocks opening; a solo shift remains possible', async () => {
  const { run, elements } = await game({ autoStart: false });
  run('cafe.budget=2;updateSetup()');
  assert.equal(elements.get('openCafeButton').disabled, true);
  await run('startDay()');
  assert.equal(run('running'), false);
  assert.equal(run('cafe.budget'), 2);
  run('toggleShift(0)');
  assert.equal(elements.get('openCafeButton').disabled, false);
  await run('startDay()');
  assert.equal(run('running'), true);
  assert.equal(run('staff.length'), 0);
  assert.equal(run('cafe.budget'), 2);
  run('timeLeft=0;endDay()');
  assert.equal(run('completedShifts(cafe.staff[0])'), 0, 'off-shift staff earn no experience');
});

test('only scheduled staff are paid, experienced staff survive reloads, and hires start at entry wage', async () => {
  const first = await game({autoStart:false});
  first.run('hireStaff();cafe.staff[0].shifts=8;toggleShift(1)');
  const reloaded = await game({saved:first.saved()});
  assert.equal(reloaded.run('staff.length'), 1);
  assert.equal(reloaded.run('shiftPayroll[0].wage'), 6);
  assert.equal(reloaded.run('cafe.budget'), 84);
  assert.equal(reloaded.run('staffWage(cafe.staff[1])'), 4);
  reloaded.run('timeLeft=0;endDay()');
  assert.equal(reloaded.run('cafe.staff[0].shifts'), 9);
  assert.equal(reloaded.run('completedShifts(cafe.staff[1])'), 0);
});

test('failed artwork loading never charges wages', async () => {
  const {run} = await game({missing:['scene.png']});
  assert.equal(run('cafe.budget'), 150);
  assert.equal(run('shiftPayroll.length'), 0);
});

test('visual special selection preserves pricing and stock rules', async () => {
  const {run, elements} = await game({autoStart:false});
  run('chooseSpecial("pastry")');
  assert.equal(run('cafe.special.kind'), 'pastry');
  assert.equal(run('cafe.special.price'), 8);
  assert.match(elements.get('specialCards').innerHTML, /aria-pressed="true"/);
  assert.match(elements.get('setupSupplies').innerHTML, /ui-milk.svg/);
  const before = run('cafe.budget');
  run('restock("milk",false,true)');
  assert.equal(run('cafe.budget'), before-4);
  assert.equal(run('cafe.stock.milk'), 11);
});


test('new game clears progression, wages, inventory, team and upgrades with fresh independent defaults', async () => {
  const { run, saved, elements } = await game({autoStart:false});
  run(`cafe.budget=900;cafe.day=12;cafe.lives=1;cafe.unlocked=2;cafe.wifi=3;
    cafe.sound=2;cafe.tables=6;cafe.stock.milk=0;cafe.staff[0].shifts=16;
    cafe.staff[0].onShift=false;cafe.staff.push({name:'Rue',shifts:8});
    cafe.regulars={Noor:{visits:7}};cafe.rating=4.9;
    requestNewGame();`);
  assert.equal(elements.get('newGameDialog').open,true);
  assert.equal(run('cafe.day'),12,'requesting a reset does not clear anything');
  run('startNewGame()');
  assert.equal(saved().day,1);
  assert.equal(saved().budget,150);
  assert.equal(saved().lives,5);
  assert.equal(saved().unlocked,0);
  assert.equal(saved().tables,3);
  assert.equal(saved().wifi,0);
  assert.equal(saved().staff.length,1);
  assert.equal(run('completedShifts(cafe.staff[0])'),0);
  assert.equal(run('payrollTotal()'),4);
  assert.equal(saved().stock.milk,6);
  assert.deepEqual(saved().regulars,{});
  assert.equal(elements.get('newGameDialog').open,false);
  run('cafe.stock.milk=1;startNewGame()');
  assert.equal(run('cafe.stock.milk'),6,'subsequent resets never mutate pristine defaults');
});

test('room drawers are exclusive and selecting a party preserves the seating board', async () => {
  const {run,elements}=await game();
  run('toggleSceneDrawer("team")');
  assert.equal(elements.get('teamDrawer').hidden,false);
  run('toggleSceneDrawer("attention")');
  assert.equal(elements.get('teamDrawer').hidden,true);
  assert.equal(elements.get('attentionDrawer').hidden,false);
  run('openFocus("machine")');
  assert.equal(elements.get('attentionDrawer').hidden,true);
  run('waitingParties=[{id:1,who:{name:"Noor"},size:1,type:"regular",wait:12}];openFocus("waiting",1)');
  assert.equal(elements.get('attentionDrawer').hidden,false);
  assert.equal(elements.get('seatingPlanner').hidden,false);
});

test('walking cadence follows ground distance and reduced motion stays still', async () => {
  const {run}=await game();
  const before=run('JSON.stringify(walkingPose(20,0))');
  run('emergenceClock+=10');
  assert.equal(run('JSON.stringify(walkingPose(20,0))'),before,'stopped feet do not cycle with time');
  assert.notEqual(run('JSON.stringify(walkingPose(35,0))'),before);
  assert.equal(run('walkingPose(22,0).liftRight'),0);
  assert(run('walkingPose(22,0).liftLeft')>0);
  assert(run('walkingPose(66,0).liftRight')>0);
  run('staff[0].role="floor";updateTeamMotion(0.1)');
  assert(run('staff[0].scene.walkDistance')>0);
  const distance=run('staff[0].scene.walkDistance');
  run('updateTeamMotion(0)');
  assert.equal(run('staff[0].scene.walkDistance'),distance);
  const reduced=await game({reducedMotion:true});
  assert.equal(reduced.run('walkingPose(50).stride'),0);
  run('drawCharacter("barista",300,300,114,ctx,{walking:true,distance:30})');
});


test('smoothed aisle segments clear furniture and guest strides stop on pause and arrival', async () => {
  const { run } = await game();
  run('cafe.tables=6;tablePositions=createTableLayout()');
  for (let table=0;table<6;table++) {
    assert.equal(run(`(()=>{const route=staffWalkPath({x:890,y:340},tableServicePoint(${table}));
      const furniture=tablePositions.slice(0,cafe.tables).map(tableFootprint);
      return route.slice(1).every((b,index)=>{const a=route[index];
        const count=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/2);
        for(let i=0;i<=count;i++) {const x=a.x+(b.x-a.x)*i/count,y=a.y+(b.y-a.y)*i/count;
          if(furniture.some(box=>x>box.left && x<box.right && y>box.top && y<box.bottom)) return false;}
        return true;});})()`),true,`aisle route to table ${table+1} stays clear`);
  }
  run(`seatCustomer('regular',{name:'Walker',drink:'tea'},0,{state:'walking'});
    for(let frame=0;frame<1000;frame++) {
      if(moveGuestTo(customers[0],{x:customers[0].targetX,y:customers[0].targetY},.05,110)) break;
    }`);
  assert.equal(run('Math.hypot(customers[0].x-customers[0].targetX,customers[0].y-customers[0].targetY)<.01'),true);
  const before=run('JSON.stringify([customers[0].x,customers[0].y,customers[0].walkDistance])');
  run('moveGuestTo(customers[0],entrance,0,130)');
  assert.equal(run('JSON.stringify([customers[0].x,customers[0].y,customers[0].walkDistance])'),before);
});


test('automatic brewing cannot take remote orders before a barista reaches the guest', async () => {
  const {run}=await game();
  run(`seatCustomer('regular',{name:'Noor',drink:'tea'},0,{state:'waiting'});
    staff[0].cd=0;updateTickets(.05);updateStaff(.05);`);
  assert.equal(run('tickets.length'),0,'brewing is not a shortcut around table service');
  run(`for(let frame=0;frame<500&&!tickets.length;frame++){updateTeamMotion(.05);updateStaff(.05);}`);
  assert.equal(run('tickets.length'),1);
  assert.equal(run('staff[0].scene.arrived'),true);
});

test('action poses ease in and out and remain tied to actual task progress', async () => {
  const {run}=await game();
  assert.equal(run('actionPose("clean",0).reach'),0);
  assert.equal(run('actionPose("clean",1).reach'),0);
  assert.equal(run('actionPose("clean",.5).reach'),1);
  run(`problems=[{id:98,kind:'spill',table:0}];handleProblem(98,true);`);
  assert.equal(run('workerActivity(staff[0],0).progress'),0,'walking to work is not working');
  const before=run('JSON.stringify(workerActivity(staff[0],0))');
  run('updateOperations(0)');
  assert.equal(run('JSON.stringify(workerActivity(staff[0],0))'),before);
  const reduced=await game({reducedMotion:true});
  assert.equal(reduced.run('actionPose("clean",.5).stroke'),0);
  assert.equal(reduced.run('actionPose("repair",.5).lean'),0);
});

test('a successful delivery creates one settling cup and pause does not advance it', async () => {
  const {run,draws}=await game();
  run(`seatCustomer('regular',{name:'Noor',drink:'tea'},0,{state:'waiting'});
    staff[0].scene={x:400,y:300,arrived:true};
    tickets=[{id:customers[0].id,drink:'tea',state:'staff-carried',price:5}];
    serve(customers[0],staff[0]);`);
  assert.equal(run('actionEffects.filter(e=>e.kind==="serve").length'),1);
  assert.equal(run('customers[0].drinkPlacedAt'),.48);
  const before=run('JSON.stringify(actionEffects)');
  run('drawActionEffects(ctx);drawActionEffects(ctx);serve(customers[0],staff[0]);');
  assert.equal(run('JSON.stringify(actionEffects)'),before,'drawing neither replays nor advances the event');
  assert(draws.length>0);
  run('emergenceClock=.6;drawCafe();drawCustomers()');
  assert.equal(run('emergenceClock>=customers[0].drinkPlacedAt'),true);
});

test('all illustrated work actions, brewing states and reduced-motion variants render safely', async () => {
  for(const reducedMotion of [false,true]) {
    const {run}=await game({reducedMotion});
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
