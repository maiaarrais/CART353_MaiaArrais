// SAVED CAFÉ

const openingStock = { cups: 12, milk: 6, pastries: 5 };
const supplyPacks = {
  cups: { name: "Clean cups", amount: 8, cost: 5, time: 3, max: 30 },
  milk: { name: "Milk", amount: 5, cost: 4, time: 3, max: 20 },
  pastries: { name: "Pastries", amount: 4, cost: 6, time: 4, max: 16 }
};
const trayCapacity = 3;
const maxLives = 5;
const missionRatingBonus = 0.25;
const staffBreakSeconds = 10;
const staffBreakRecovery = 40;
const staffWalkSpeed = 235;
const staffDecisionInterval = 0.2;

const startingCafe = {
  budget: 150,
  day: 1,
  lives: maxLives,
  unlocked: 0,
  successfulShifts: 0,
  tables: 3,
  wifi: 0,
  sound: 0,
  price: 5,
  music: 3,
  audioMuted: false,
  stock: { ...openingStock },
  special: { kind: "none", price: 4, limit: 5 },
  rep: { student: 0, social: 0, regular: 0 },
  staff: [{ name: "Juno", sprite: "barista", speed: 1.3, sloppy: 0.25, warmth: 0 }],
  regulars: {}, // returning customers remember how they were treated
  rating: 3, // neighbourhood rating, smoothed from daily reviews
  trend: null // today's neighbourhood trend: { day, id }
};

// Capture pristine defaults before the live café can change nested objects.
const freshCafeTemplate = JSON.stringify(startingCafe);
let lastLifeChange = 0;
let cafe;
let shiftStateReady = false;
let checkpointElapsed = 0;

try {
  cafe = {
    ...JSON.parse(freshCafeTemplate),
    ...JSON.parse(localStorage.getItem("cafeSave"))
  };
} catch {
  cafe = JSON.parse(freshCafeTemplate);
}
cafe.lives = Number.isFinite(cafe.lives)
  ? Math.max(0, Math.min(maxLives, Math.floor(cafe.lives)))
  : maxLives;
cafe.rep = { ...startingCafe.rep, ...cafe.rep };
cafe.staff = cafe.staff || [...startingCafe.staff];
cafe.regulars = cafe.regulars || {};
cafe.rating = Number.isFinite(cafe.rating) ? cafe.rating : 3;
cafe.successfulShifts = Math.max(
  cafe.unlocked || 0,
  Math.floor(Number(cafe.successfulShifts) || 0)
);

// Sound is a player preference, separate from the simulated room volume.
cafe.audioMuted = cafe.audioMuted === true;
const cafeAudio = window.createCafeAudio?.({ muted: cafe.audioMuted }) || {
  unlock() {},
  update() {},
  play() {},
  setMuted() {}
};
let audioScreen = "scenario";
function syncCafeAudio() {
  cafeAudio.update({
    active: audioScreen === "play" && running && !paused && !guestDrag?.active,
    visible: document.visibilityState !== "hidden",
    music: cafe.music,
    liveAct: !!liveAct,
    brewing:
      tickets.some((ticket) => ticket.state === "brewing") &&
      !problems.some((problem) => problem.kind === "machine")
  });
}
function renderAudioButtons() {
  const icon = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z"/>${
    cafe.audioMuted
      ? '<path d="m17 9 5 6m0-6-5 6"/>'
      : '<path d="M17 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>'
  }</svg>`;
  for (const id of ["audioButton", "homeAudioButton"]) {
    const button = document.getElementById(id);
    if (!button) continue;
    button.innerHTML = icon;
    button.setAttribute("aria-label", cafe.audioMuted ? "Unmute all audio" : "Mute all audio");
    button.setAttribute("aria-pressed", String(cafe.audioMuted));
    button.title = cafe.audioMuted ? "Sound off · click to unmute" : "Sound on · click to mute";
  }
}
function toggleAudio() {
  cafe.audioMuted = !cafe.audioMuted;
  cafeAudio.unlock();
  cafeAudio.setMuted(cafe.audioMuted);
  renderAudioButtons();
  syncCafeAudio();
  saveGame();
}
for (const event of ["pointerdown", "keydown"]) {
  document.addEventListener(event, () => cafeAudio.unlock(), { capture: true });
}

cafe.stock = Object.fromEntries(
  Object.keys(openingStock).map((key) => [
    key,
    Number.isFinite(cafe.stock?.[key])
      ? Math.max(0, Math.min(supplyPacks[key].max, Math.floor(cafe.stock[key])))
      : openingStock[key]
  ])
);
cafe.special = { ...startingCafe.special, ...cafe.special };
if (!["none", "quick", "pastry"].includes(cafe.special.kind)) cafe.special.kind = "none";
cafe.special.price = Math.max(2, Math.min(12, Number(cafe.special.price) || 4));
cafe.special.limit = Math.max(1, Math.min(10, Math.floor(Number(cafe.special.limit) || 5)));

function saveGame() {
  try {
    if (shiftStateReady && running) cafe.activeShift = captureShift();
    localStorage.setItem("cafeSave", JSON.stringify(cafe));
    checkpointElapsed = 0;
  } catch (error) {
    console.warn("Progress could not be saved in this browser.", error);
  }
}

// Staff are paid for a booked shift. Experience belongs to each employee,
// so old saves and new hires both start fairly at the entry wage.
let shiftPayroll = [];
function completedShifts(member) {
  return Math.max(0, Math.floor(Number(member.shifts) || 0));
}
function staffWage(member) {
  return Math.min(7, 4 + Math.floor(completedShifts(member) / 4));
}
function scheduledStaff() {
  return cafe.staff.filter((member) => member.onShift !== false);
}
function payrollTotal() {
  return scheduledStaff().reduce((sum, member) => sum + staffWage(member), 0);
}
function toggleShift(index) {
  if (running || startingDay || !cafe.staff[index]) return;
  cafe.staff[index].onShift = cafe.staff[index].onShift === false;
  saveGame();
  updateSetup();
}
function renderShiftPlanner() {
  const total = payrollTotal();
  document.getElementById("shiftTotal").textContent = `$${total} / shift`;
  document.getElementById("shiftRoster").innerHTML = cafe.staff
    .map((member, index) => {
      const shifts = completedShifts(member),
        wage = staffWage(member);
      const raise = wage < 7 ? `${4 - (shifts % 4)} shifts to $${wage + 1}` : "Top wage";
      return /* HTML */ `<button
        class="roster-member ${member.onShift === false ? "off-shift" : ""}"
        onclick="toggleShift(${index})"
        aria-pressed="${member.onShift !== false}"
        aria-label="${esc(member.name)}, $${wage} per shift, ${raise}, ${member.onShift === false
          ? "off today"
          : "working today"}"
      >
        <img
          src="assets/${member.name === "Juno"
            ? "Barista1.png"
            : member.name === "Rue"
              ? "barista2.png"
              : "Manager.png"}"
          alt=""
        /><span><b>${esc(member.name)}</b><small>$${wage} · ${raise}</small></span
        ><span
          class="shift-check"
          aria-hidden="true"
          >${member.onShift === false ? "−" : "✓"}</span
        >
      </button>`;
    })
    .join("");
  document.getElementById("shiftNote").textContent =
    total > cafe.budget
      ? "Choose fewer baristas to afford this shift. You can also work solo."
      : total
        ? `$${total} paid on opening · $${cafe.budget - total} left for supplies`
        : "Solo shift · you take orders, brew and deliver.";
  document.getElementById("openCafeButton").disabled = total > cafe.budget;
}
function chooseSpecial(kind) {
  if (running) return;
  document.getElementById("specialKind").value = kind;
  setDailySpecial();
}
function renderSpecialCards() {
  document.getElementById("specialCards").innerHTML = [
    ["none", "cup", "House menu", "Your regular coffees"],
    ["quick", "quick", "Espresso", "Quick visits · 3s"],
    ["pastry", "pastry", "Coffee + pastry", "+5 mood · 1 pastry"]
  ]
    .map(
      ([kind, image, name, detail]) =>
        /* HTML */ `<button
          class="special-card"
          onclick="chooseSpecial('${kind}')"
          aria-pressed="${cafe.special.kind === kind}"
          title="${detail}"
        >
          <img
            src="assets/ui-${image}-painted.png"
            alt=""
          /><strong>${name}</strong><small>${detail}</small>
        </button>`
    )
    .join("");
}
function renderPauseButton() {
  const button = document.getElementById("pauseButton");
  button.innerHTML = `<span aria-hidden="true">${paused ? "▷" : "Ⅱ"}</span>`;
  button.setAttribute("aria-label", paused ? "Resume game" : "Pause game");
  button.title = paused ? "Resume game" : "Pause game";
  button.setAttribute("aria-pressed", String(paused));
}
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    managerFeedback(
      "Fullscreen is unavailable in this browser. The café already uses the window width."
    );
  }
}

// Keep controls inside the room, with the title and lives above it.
let boardFilter = "guests";
function closeSceneDrawer() {
  document.getElementById("sceneStage").dataset.drawer = "";
  for (const name of ["attention", "team", "journal"]) {
    document.getElementById(`${name}Drawer`).hidden = true;
    document.getElementById(`${name}Toggle`).setAttribute("aria-expanded", "false");
  }
}
function toggleSceneDrawer(name) {
  const wasOpen = document.getElementById("sceneStage").dataset.drawer === name;
  openFocus("none");
  closeSceneDrawer();
  if (wasOpen || !["attention", "team", "journal"].includes(name)) return;
  document.getElementById("sceneStage").dataset.drawer = name;
  document.getElementById(`${name}Drawer`).hidden = false;
  document.getElementById(`${name}Toggle`).setAttribute("aria-expanded", "true");
  if (name === "attention") {
    setBoardFilter(
      waitingParties.some((p) => p.wait < 7)
        ? "guests"
        : problems.some((p) => !p.assigned)
          ? "room"
          : waitingParties.length
            ? "guests"
            : requests.length
              ? "requests"
              : "guests"
    );
  }
}
function setBoardFilter(name) {
  if (!["guests", "requests", "room"].includes(name)) return;
  boardFilter = name;
  document.getElementById("attentionDrawer").scrollTop = 0;
  updateBoardView();
}

function customerNeedsAttention(c) {
  return (
    isSeated(c) &&
    ((c.state === "waiting" && c.timer / c.patience > 0.55) ||
      (c.repeatPending && remainingVisit(c) <= 5) ||
      c.happiness < 50 ||
      (c.type === "social" && !(c.quietFor > 0) && c.table !== quietTable && noise > 5))
  );
}

function updateBoardView() {
  const planning = focus.kind === "waiting" && waitingParties.some((p) => p.id === focus.id);
  const bookings = activeBookings();
  const concerns = new Set(customers.filter(customerNeedsAttention).map((c) => c.partyId)).size;
  const counts = {
    guests: waitingParties.length + bookings.length,
    requests: requests.length,
    room: problems.filter((p) => !p.assigned).length + concerns
  };
  for (const [name, count] of Object.entries(counts)) {
    const id = name[0].toUpperCase() + name.slice(1);
    document
      .getElementById(`board${id}`)
      .setAttribute("aria-pressed", String(boardFilter === name));
    document.getElementById(`board${id}Count`).textContent = count || "";
  }
  document.getElementById("boardFilters").hidden = !!planning;
  document.getElementById("boardHint").hidden = !!planning;
  document.getElementById("boardHint").textContent = {
    guests: "Choose a party, then a highlighted table.",
    requests: "Choose a request to answer it.",
    room: "Choose a problem to handle it."
  }[boardFilter];
  document.getElementById("boardWaitingSection").hidden = planning || boardFilter !== "guests";
  document.getElementById("boardBookingsSection").hidden =
    planning || boardFilter !== "guests" || (!bookings.length && !liveAct);
  document.getElementById("boardRequestsSection").hidden = planning || boardFilter !== "requests";
  document.getElementById("boardProblemsSection").hidden = planning || boardFilter !== "room";
  document.getElementById("boardConcernsSection").hidden =
    planning || boardFilter !== "room" || !concerns;
}

function showGuestList() {
  openFocus("none");
  toggleSceneDrawer("attention");
  setBoardFilter("guests");
}

function showSeatingOptions() {
  if (focus.kind !== "waiting" || !waitingParties.some((p) => p.id === focus.id)) return;
  closeSceneDrawer();
  document.getElementById("sceneStage").dataset.drawer = "attention";
  document.getElementById("attentionDrawer").hidden = false;
  document.getElementById("attentionToggle").setAttribute("aria-expanded", "true");
  updateBoardView();
  document.getElementById("seatingPlannerTitle").setAttribute("tabindex", "-1");
  document.getElementById("seatingPlannerTitle").focus();
}

function updateAttentionBadge() {
  updateBoardView();
  const count =
    waitingParties.length + requests.length + problems.filter((p) => !p.assigned).length;
  document.getElementById("attentionCount").textContent = count;
  const button = document.getElementById("attentionToggle");
  button.dataset.urgent = String(
    waitingParties.some((p) => p.wait < 7) || problems.some((p) => !p.assigned)
  );
  button.setAttribute(
    "aria-label",
    `${waitingParties.length} waiting parties, ${requests.length} requests, ${
      problems.filter((p) => !p.assigned).length
    } problems. Open café board.`
  );
}
function requestNewGame() {
  if (running || startingDay) return;
  document.getElementById("newGameDialog").showModal();
}
function startNewGame() {
  if (running || startingDay) return;
  const audioMuted = cafe.audioMuted;
  cafe = { ...JSON.parse(freshCafeTemplate), audioMuted };
  tablePositions = createTableLayout();
  cafe.tableLayout = tablePositions;
  cafe.tableLayoutVersion = 2;
  shiftPayroll = [];
  activeDayMission = null;
  lastLifeChange = 0;
  closeSceneDrawer();
  document.getElementById("newGameDialog").close();
  document.getElementById("message").textContent = "";
  saveGame();
  showScreen("scenario");
}

// Keep the café and active shift in one localStorage record. This makes wage
// reservation, stock spending and the resumable simulation one atomic write.
function captureShift() {
  return {
    version: 1,
    day: cafe.day,
    state: {
      customers,
      dirtyTables,
      focus,
      counterTab,
      quietTable,
      walkInsHeldFor,
      walkInHoldCooldown,
      floatingNotes,
      actionEffects,
      gameSpeed,
      waitingParties,
      partyNumber,
      timeLeft,
      spawnTimer,
      customerNumber,
      story,
      emergenceClock,
      visitors,
      sales,
      noise,
      selectedCustomer,
      tickets,
      stock,
      dailySpecial,
      managerTask,
      managerActor,
      deliveries,
      problems,
      operationNumber,
      nextProblemIn,
      problemSequence,
      operationsStats,
      outcomes,
      effects,
      arrivals,
      satisfactionTotal,
      completedVisits,
      customerSpending,
      activeDayMission,
      missionStats,
      reputationAtOpening,
      requests,
      reservations,
      liveAct,
      requestSeq,
      nextRequestIn,
      reviews,
      shiftPayroll,
      recentEvents,
      staff: staff.map((member) => ({
        ...member,
        job: member.job
          ? {
              ...member.job,
              tickets: undefined,
              ticketIds: member.job.tickets?.map((ticket) => ticket.id)
            }
          : null
      })),
      links: links.map((link) => ({ a: link.a.id, b: link.b.id, kind: link.kind })),
      seenLinks: [...seenLinks],
      maps: Object.fromEntries(
        [
          ["episodes", neighbourEpisodes],
          ["cooldowns", neighbourCooldowns],
          ["reactions", neighbourReactions],
          ["flashes", connectionFlashes],
          ["moments", emergenceMoments],
          ["relief", neighbourRelief],
          ["exposure", neighbourExposure]
        ].map(([key, value]) => [key, [...value]])
      )
    }
  };
}

function validShift(snapshot) {
  try {
    return validateShift(snapshot);
  } catch {
    return false;
  }
}

function validateShift(snapshot) {
  if (!snapshot || snapshot.version !== 1 || snapshot.day !== cafe.day || cafe.lives <= 0)
    return false;
  const state = snapshot.state;
  if (!state || typeof state !== "object") return false;
  const numbers = [
    "timeLeft",
    "spawnTimer",
    "partyNumber",
    "customerNumber",
    "emergenceClock",
    "visitors",
    "sales",
    "noise",
    "walkInsHeldFor",
    "walkInHoldCooldown",
    "operationNumber",
    "nextProblemIn",
    "problemSequence",
    "satisfactionTotal",
    "completedVisits",
    "requestSeq",
    "nextRequestIn"
  ];
  if (
    !numbers.every((key) => Number.isFinite(state[key])) ||
    state.timeLeft < 0 ||
    state.timeLeft > 60 ||
    ![0.65, 1].includes(state.gameSpeed)
  )
    return false;
  const lists = [
    "customers",
    "dirtyTables",
    "floatingNotes",
    "actionEffects",
    "waitingParties",
    "story",
    "tickets",
    "staff",
    "deliveries",
    "problems",
    "requests",
    "reservations",
    "reviews",
    "shiftPayroll",
    "recentEvents",
    "links",
    "seenLinks"
  ];
  if (!lists.every((key) => Array.isArray(state[key]))) return false;
  const records = [
    "stock",
    "managerActor",
    "operationsStats",
    "outcomes",
    "effects",
    "arrivals",
    "customerSpending",
    "activeDayMission",
    "missionStats",
    "maps",
    "focus"
  ];
  if (
    !records.every(
      (key) => state[key] && typeof state[key] === "object" && !Array.isArray(state[key])
    )
  )
    return false;
  if (
    !["episodes", "cooldowns", "reactions", "flashes", "moments", "relief", "exposure"].every(
      (key) =>
        Array.isArray(state.maps[key]) &&
        state.maps[key].every((pair) => Array.isArray(pair) && pair.length === 2)
    )
  )
    return false;
  if (
    !Object.keys(supplyPacks).every(
      (key) =>
        Number.isInteger(state.stock[key]) &&
        state.stock[key] >= 0 &&
        state.stock[key] <= supplyPacks[key].max
    )
  )
    return false;
  if (
    !state.customers.every(
      (customer) =>
        customer &&
        Number.isInteger(customer.id) &&
        customerTypes[customer.type] &&
        Number.isInteger(customer.table) &&
        customer.table >= 0 &&
        customer.table < cafe.tables &&
        Number.isFinite(customer.x) &&
        Number.isFinite(customer.y)
    )
  )
    return false;
  if (new Set(state.customers.map((customer) => customer.id)).size !== state.customers.length)
    return false;
  if (
    !state.staff.every(
      (member) =>
        member &&
        typeof member.name === "string" &&
        (!member.job ||
          !member.job.ticketIds ||
          member.job.ticketIds.every((id) => state.tickets.some((ticket) => ticket.id === id)))
    )
  )
    return false;
  if (
    !Object.keys(customerTypes).every(
      (type) =>
        ["served", "guests", "revenue"].every((key) =>
          Number.isFinite(state.customerSpending[type]?.[key])
        ) &&
        ["time", "experience", "happy"].every((key) =>
          Number.isFinite(state.missionStats[type]?.[key])
        ) &&
        Number.isFinite(state.arrivals[type])
    )
  )
    return false;
  if (
    !["happy", "unhappy", "unserved", "turnedAway"].every((key) =>
      Number.isFinite(state.outcomes[key])
    )
  )
    return false;
  if (
    !dailyFocuses[state.activeDayMission.focus] ||
    typeof state.activeDayMission.title !== "string" ||
    !["sales", "happy", "satisfaction"].every((key) => Number.isFinite(state.activeDayMission[key]))
  )
    return false;
  if (
    !state.tickets.every(
      (ticket) =>
        ticket &&
        drinks[ticket.drink] &&
        Number.isFinite(ticket.timer) &&
        ["queued", "brewing", "ready", "carried", "staff-carried"].includes(ticket.state) &&
        state.customers.some((customer) => customer.id === ticket.id)
    )
  )
    return false;
  if (
    !state.requests.every(
      (request) =>
        request && requestKinds[request.kind] && request.data && Number.isFinite(request.ttl)
    )
  )
    return false;
  return state.shiftPayroll.every(
    (paid) =>
      paid &&
      typeof paid.name === "string" &&
      Number.isInteger(paid.wage) &&
      paid.wage >= 4 &&
      paid.wage <= 7
  );
}

function renderResumeOption() {
  const pending = !!cafe.activeShift;
  const valid = pending && validShift(cafe.activeShift);
  const button = document.getElementById("resumeShiftButton");
  const note = document.getElementById("resumeSummary");
  document.getElementById("prepareCafeButton").hidden = pending;
  button.hidden = !pending;
  button.disabled = pending && !valid;
  note.hidden = !pending;
  if (valid) {
    button.textContent = "Resume shift";
    note.textContent = `Day ${cafe.day} · ${Math.ceil(
      cafe.activeShift.state.timeLeft
    )}s left · Team already paid`;
  } else if (pending) {
    note.textContent =
      "This saved shift could not be read. Your save has been kept; use New game if you want to reset it.";
  }
}

function restoreShift(snapshot) {
  // Detach the restored objects from the last saved snapshot before they mutate.
  const state = JSON.parse(JSON.stringify(snapshot.state));
  ({
    customers,
    dirtyTables,
    focus,
    counterTab,
    quietTable,
    walkInsHeldFor,
    walkInHoldCooldown,
    floatingNotes,
    actionEffects,
    gameSpeed,
    waitingParties,
    partyNumber,
    timeLeft,
    spawnTimer,
    customerNumber,
    story,
    emergenceClock,
    visitors,
    sales,
    noise,
    selectedCustomer,
    tickets,
    stock,
    dailySpecial,
    managerTask,
    managerActor,
    deliveries,
    problems,
    operationNumber,
    nextProblemIn,
    problemSequence,
    operationsStats,
    outcomes,
    effects,
    arrivals,
    satisfactionTotal,
    completedVisits,
    customerSpending,
    activeDayMission,
    missionStats,
    requests,
    reservations,
    liveAct,
    requestSeq,
    nextRequestIn,
    reviews,
    shiftPayroll,
    staff
  } = state);
  reputationAtOpening = Object.fromEntries(
    Object.keys(customerTypes).map((type) => [
      type,
      Number.isFinite(state.reputationAtOpening?.[type])
        ? state.reputationAtOpening[type]
        : cafe.rep[type]
    ])
  );
  // Ticket identity is shared by the tray, service queue and each staff job.
  // JSON duplicates objects; reconnect them so delivery still serves exactly once.
  staff.forEach((member) => {
    if (!member.job) return;
    if (member.job.ticketIds)
      member.job.tickets = member.job.ticketIds.map((id) =>
        tickets.find((ticket) => ticket.id === id)
      );
    delete member.job.ticketIds;
  });
  links = state.links
    .map((link) => ({ ...link, a: findCustomer(link.a), b: findCustomer(link.b) }))
    .filter((link) => link.a && link.b);
  seenLinks = new Set(state.seenLinks);
  neighbourEpisodes = new Map(state.maps.episodes);
  neighbourCooldowns = new Map(state.maps.cooldowns);
  neighbourReactions = new Map(state.maps.reactions);
  connectionFlashes = new Map(state.maps.flashes);
  emergenceMoments = new Map(state.maps.moments);
  neighbourRelief = new Map(state.maps.relief);
  neighbourExposure = new Map(state.maps.exposure);
  guestDrag = null;
  suppressCanvasClick = false;
  hoveredTable = null;
  previewTable = null;
  closeSceneDrawer();
  // Open the saved situation again, if it is still relevant, but leave time paused.
  const savedFocus = { ...focus };
  focus = { kind: "none", id: null };
  paused = true;
  running = true;
  renderPlayHeading();
  renderPauseButton();
  document.getElementById("speedControl").value = String(gameSpeed);
  renderStaff();
  renderInbox();
  renderBoard();
  renderWaiting();
  document.getElementById("eventLog").innerHTML = "";
  recentEvents = [];
  for (const event of state.recentEvents.slice().reverse()) addEvent(event.message, event.warning);
  phaseIndex = -1;
  updatePhase(false);
  openFocus(savedFocus.kind, savedFocus.id);
  showScreen("play");
  document.getElementById("actionFeedback").textContent =
    "Shift restored · paused. Press play when you’re ready.";
  updateLiveStats();
  drawCafe();
  drawCustomers();
}

async function resumeDay() {
  if (running || startingDay) return;
  if (!validShift(cafe.activeShift)) {
    renderResumeOption();
    return;
  }
  startingDay = true;
  const button = document.getElementById("resumeShiftButton");
  button.disabled = true;
  await assetsReady;
  startingDay = false;
  button.disabled = false;
  if (failedAssets.length) {
    document.getElementById("resumeSummary").textContent = `Could not load: ${failedAssets.join(
      ", "
    )}. Reload to try resuming again.`;
    return;
  }
  restoreShift(cafe.activeShift);
  saveGame();
  lastFrame = performance.now();
  animationFrameId = requestAnimationFrame(gameLoop);
}

function renderPlayHeading() {
  const mission = activeDayMission;
  document.getElementById("activeMission").textContent = `Day ${cafe.day} · ${mission.title}`;
  document.getElementById("salesGoal").textContent = mission.sales;
  document.getElementById("happyGoal").textContent = mission.happy;
  document.getElementById("satisfactionGoal").textContent = mission.satisfaction;
  document.getElementById("happyLabel").textContent =
    mission.targetType === "student"
      ? "Happy students"
      : mission.targetType === "social"
        ? "Happy social guests"
        : "Happy visits";
  document.getElementById("liveSatisfactionLabel").textContent = (
    dailyFocuses[mission.focus] || dailyFocuses.balanced
  ).experience;
  document.getElementById("liveMusic").value = cafe.music;
  document.getElementById("liveMusicValue").textContent = cafe.music;
}

// --------------------
// RUN LIVES AND KEEPSAKES
// --------------------

function lifeIcon(filled, extraClass = "") {
  return /* HTML */ `<svg
    class="life-heart ${filled ? "is-filled" : "is-empty"} ${extraClass}"
    viewBox="0 0 28 28"
    aria-hidden="true"
  >
    <path d="M14 24S4 18 4 11a6 6 0 0 1 10-4 6 6 0 0 1 10 4c0 7-10 13-10 13z" />
  </svg>`;
}

function renderLives() {
  for (const id of ["scenarioLives", "setupLives", "playLives", "resultLives", "restartLives"]) {
    const meter = document.getElementById(id);
    if (!meter) continue;
    const change = id === "resultLives" ? lastLifeChange : 0;
    const key = `${cafe.lives}:${change}`;
    if (meter.dataset.key !== key) {
      meter.dataset.key = key;
      meter.innerHTML = Array.from({ length: maxLives }, (_, index) =>
        lifeIcon(
          index < cafe.lives,
          change > 0 && index === cafe.lives - 1
            ? "is-restored"
            : change < 0 && index === cafe.lives
              ? "is-lost"
              : ""
        )
      ).join("");
    }
    meter.classList.toggle("is-critical", cafe.lives === 1);
    meter.setAttribute("aria-label", `${cafe.lives} of ${maxLives} lives remaining`);
    meter.title = `${cafe.lives}/${maxLives} lives · All goals: +1 · Miss 2 or 3: −1 · Miss 1: unchanged`;
  }
}

function applyLifeResult(goals) {
  const met = goals.filter((goal) => goal.value >= goal.target).length;
  const before = cafe.lives;
  const missed = goals.length - met;
  const change = missed === 0 ? 1 : missed >= 2 ? -1 : 0;
  cafe.lives = Math.max(0, Math.min(maxLives, before + change));
  lastLifeChange = cafe.lives - before;
  return met;
}

function keepsakeChoices() {
  const choices = [];
  if (cafe.tables > 0)
    choices.push({
      id: "tables",
      kind: "tables",
      title: "One table",
      detail: "Begin with 4 tables",
      icon: "table"
    });
  for (const [index, member] of cafe.staff.entries()) {
    if (member.name === startingCafe.staff[0].name) continue;
    choices.push({
      id: `staff-${index}`,
      kind: "staff",
      member,
      title: `Keep ${member.name}`,
      detail: `Juno + ${member.name} on Day 1`,
      icon: "staff"
    });
  }
  if (cafe.wifi > 0)
    choices.push({
      id: "wifi",
      kind: "wifi",
      title: "Wi-Fi",
      detail: "Bring 1 upgrade level",
      icon: "wifi"
    });
  if (cafe.sound > 0)
    choices.push({
      id: "sound",
      kind: "sound",
      title: "Acoustics",
      detail: "Bring 1 upgrade level",
      icon: "sound"
    });
  return choices;
}

function keepsakeIcon(kind) {
  const paths = {
    table: '<path d="M8 20h48v10H8zM13 30v24M51 30v24M24 30v15M42 30v15"/>',
    staff: '<path d="M24 13v10l-9 10v23h34V33l-9-10V13zM24 13h16M24 23h16M25 37h14v9H25z"/>',
    wifi: '<path d="M10 25a34 34 0 0 1 44 0M18 34a22 22 0 0 1 28 0M26 43a10 10 0 0 1 12 0"/><circle cx="32" cy="51" r="2"/>',
    sound: '<path d="M13 26h10l12-10v32L23 38H13zM44 25a13 13 0 0 1 0 14M51 19a22 22 0 0 1 0 26"/>'
  };
  return /* HTML */ `<svg
    viewBox="0 0 64 64"
    fill="none"
    stroke="currentColor"
    stroke-width="3"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    ${paths[kind]}
  </svg>`;
}

function renderKeepsakes() {
  const choices = keepsakeChoices();
  document.getElementById("keepsakeChoices").dataset.count = choices.length;
  document.getElementById("keepsakeChoices").innerHTML = choices
    .map(
      (choice) =>
        /* HTML */ `<button
          class="keepsake-card"
          onclick="restartWithKeepsake('${choice.id}')"
          aria-label="Restart on Day 1: ${esc(choice.title)}. ${esc(choice.detail)}."
        >
          <span class="keepsake-art">${keepsakeIcon(choice.icon)}</span
          ><strong>${esc(choice.title)}</strong><small>${esc(choice.detail)}</small>
        </button>`
    )
    .join("");
  document.getElementById("restartFresh").hidden = choices.length > 0;
}

function restartWithKeepsake(id) {
  if (running || cafe.lives > 0) return;
  const choices = keepsakeChoices();
  const choice = choices.find((item) => item.id === id);
  if (!choice && !(id === "none" && choices.length === 0)) return;
  const fresh = JSON.parse(freshCafeTemplate);
  if (choice?.kind === "tables") fresh.tables++;
  else if (choice?.kind === "staff")
    fresh.staff.push({ ...choice.member, shifts: 0, onShift: true });
  else if (choice?.kind === "wifi" || choice?.kind === "sound") fresh[choice.kind] = 1;
  if (choice) fresh.keepsake = { kind: choice.kind, name: choice.title };
  fresh.audioMuted = cafe.audioMuted;
  cafe = fresh;
  tablePositions = createTableLayout();
  cafe.tableLayout = tablePositions;
  cafe.tableLayoutVersion = 2;
  lastLifeChange = 0;
  saveGame();
  showScreen("scenario");
}

// --------------------
// DAILY MISSIONS
// --------------------

const missions = [
  {
    title: "A Quiet Neighborhood Café",
    description: "Create a peaceful place for students and regulars.",
    hint: "Think about music, noise, and seating.",
    sales: 20,
    satisfaction: 65,
    happy: 3
  },
  {
    title: "The Lunch Rush",
    description: "Serve a busy crowd without losing customers.",
    hint: "More tables help, but service can become overwhelming.",
    sales: 35,
    satisfaction: 65,
    happy: 4
  },
  {
    title: "The Study Crowd",
    description: "Make students comfortable without losing regular customers.",
    hint: "Good Wi-Fi attracts students, but they stay longer.",
    sales: 30,
    satisfaction: 75,
    happy: 4
  }
];

const dailyFocuses = {
  study: {
    label: "Study café",
    short: "Study",
    icon: "▤",
    type: "student",
    experience: "Study comfort",
    description: "Give students a calm place to work, keep them happy, and cover your costs.",
    hint: "Keep local noise low, distracting neighbours apart, and fix connection problems. Students spend less, so supplies and repeat drinks matter."
  },
  lively: {
    label: "Lively café",
    short: "Lively",
    icon: "♫",
    type: "social",
    experience: "Social buzz",
    description: "Bring social tables together for good company and a lively, comfortable room.",
    hint: "Social groups, nearby social parties and live music build buzz. Keep noise comfortable; quiet requests, quiet tables and sound panels can reduce the good buzz too."
  },
  balanced: {
    label: "Neighbourhood café",
    short: "Balanced",
    icon: "☕",
    type: null,
    experience: "Visit satisfaction",
    description: "Welcome a mixed crowd, serve happy visits, and keep the café earning.",
    hint: "Balance service, noise and different guests' needs. Everyone's completed visit contributes."
  }
};

function buildDailyMission() {
  const base = missions[Math.min(cafe.unlocked, missions.length - 1)];
  const trend = getTrend();
  const focus =
    trend.id === "exams" || trend.id === "rain"
      ? "study"
      : trend.id === "festival"
        ? "lively"
        : "balanced";
  const config = dailyFocuses[focus];
  const tier = Math.max(0, Math.floor(cafe.successfulShifts / 3));
  const earnings = Math.min(90, base.sales + tier * 10);
  const happy = Math.min(10, base.happy + tier);
  return {
    ...base,
    focus,
    targetType: config.type,
    title: trend.title,
    eventId: trend.id,
    eventBlurb: trend.blurb,
    description: config.description,
    hint: config.hint,
    sales:
      focus === "study"
        ? Math.round(earnings * 0.85)
        : focus === "lively"
          ? Math.round(earnings * 1.05)
          : earnings,
    happy: focus === "balanced" ? happy : Math.max(2, Math.ceil(happy * 0.7)),
    satisfaction: Math.min(85, base.satisfaction + tier)
  };
}

function getMission() {
  return running && activeDayMission ? activeDayMission : buildDailyMission();
}

function missionGoalDefinitions(mission) {
  const config = dailyFocuses[mission.focus] || dailyFocuses.balanced;
  return [
    { key: "sales", label: "Earnings", target: mission.sales, prefix: "$", suffix: "" },
    {
      key: config.type ? "focusExperience" : "satisfaction",
      label: config.experience,
      target: mission.satisfaction,
      prefix: "",
      suffix: "%"
    },
    {
      key: config.type ? "focusHappy" : "happy",
      label:
        config.type === "student"
          ? "Happy student visits"
          : config.type === "social"
            ? "Happy social visits"
            : "Happy completed visits",
      target: mission.happy,
      prefix: "",
      suffix: ""
    }
  ];
}

function renderSetupMission() {
  const mission = getMission();
  document.getElementById("setupTrendText").textContent = `${
    mission.eventBlurb
  } Neighbourhood rating: ★ ${cafe.rating.toFixed(1)}.`;
  document.getElementById("setupMissionName").textContent = mission.title;
  document.getElementById("setupMissionGoals").innerHTML = missionGoalDefinitions(mission)
    .map(
      (goal) =>
        `<span><strong>${goal.prefix}${goal.target}${goal.suffix}</strong>${esc(goal.label)}</span>`
    )
    .join("");
}

function freshMissionStats() {
  return Object.fromEntries(
    Object.keys(customerTypes).map((type) => [type, { time: 0, experience: 0, happy: 0 }])
  );
}

function recordMissionAtmosphere(inside, neighbours, level, dt) {
  if (dt <= 0) return;
  const distraction = new Map(),
    buzz = new Map();
  const socialGroups = new Map();
  for (const guest of inside) {
    if (
      guest.type !== "social" ||
      !isSeated(guest) ||
      guest.quietFor > 0 ||
      guest.table === quietTable
    )
      continue;
    const key = guest.partyId ?? guest.id;
    socialGroups.set(key, (socialGroups.get(key) || 0) + 1);
  }
  const disconnected = new Set(
    problems.filter((problem) => problem.kind === "wifi").map((problem) => problem.customerId)
  );
  for (const link of neighbours) {
    if (link.kind === "annoy")
      distraction.set(
        link.quiet.id,
        (distraction.get(link.quiet.id) || 0) + Math.abs(link.aRate < 0 ? link.aRate : link.bRate)
      );
    if (link.kind === "buzz" && link.a.type === "social" && link.b.type === "social") {
      buzz.set(link.a.id, (buzz.get(link.a.id) || 0) + Math.max(0, link.aRate));
      buzz.set(link.b.id, (buzz.get(link.b.id) || 0) + Math.max(0, link.bRate));
    }
  }
  for (const guest of inside.filter((guest) => guest.state === "drinking")) {
    const stats = missionStats[guest.type];
    const local = noiseAtTable(guest.table, level);
    stats.time += dt;
    if (guest.type === "student") {
      const comfort =
        local <= customerTypes.student.noiseTolerance && !disconnected.has(guest.id)
          ? Math.max(0, 1 - (distraction.get(guest.id) || 0) / 2.5)
          : 0;
      stats.experience += comfort * dt;
    } else if (guest.type === "social") {
      const comfortable =
        local >= 3 &&
        local <= customerTypes.social.noiseTolerance &&
        !(guest.quietFor > 0) &&
        guest.table !== quietTable;
      if (comfortable) {
        const groupBuzz =
          socialGroups.get(guest.partyId ?? guest.id) > 1 ? Math.max(0.3, 1 - cafe.sound * 0.2) : 0;
        const companyBuzz = Math.min(1, (buzz.get(guest.id) || 0) / 0.8);
        stats.experience += (liveAct ? 1 : Math.max(groupBuzz, companyBuzz)) * dt;
      }
    }
  }
}

function missionExperience(mission) {
  const stats = missionStats[mission.targetType];
  return stats?.time > 0
    ? Math.round(Math.max(0, Math.min(1, stats.experience / stats.time)) * 100)
    : 0;
}

function liveMissionMarkup(mission) {
  const satisfaction = completedVisits ? Math.round(satisfactionTotal / completedVisits) : 0;
  return /* HTML */ `<p class="mission-measure-note">${esc(mission.eventBlurb || "")}</p>
    <div class="live-mission-goals">
      ${missionGoalResults(mission, satisfaction)
        .map(
          (goal) =>
            /* HTML */ `<div class="live-mission-goal">
              <div>
                <span>${esc(goal.label)}</span
                ><strong
                  >${goal.prefix}${goal.value}${goal.suffix} /
                  ${goal.prefix}${goal.target}${goal.suffix}</strong
                >
              </div>
              <progress
                max="${goal.target}"
                value="${Math.min(goal.target, Math.max(0, goal.value))}"
                aria-label="${esc(goal.label)}"
              ></progress>
            </div>`
        )
        .join("")}
    </div>
    <p class="mission-reward">All three goals: +0.25 ★ and one life, up to their limits.</p>
    <p class="mission-measure-note">
      ${mission.focus === "study"
        ? "Comfort tracks students' time with tolerable local noise, little distraction and no connection problems."
        : mission.focus === "lively"
          ? "Buzz tracks social guests' time chatting with their group, enjoying nearby social company or live music, at a comfortable lively volume."
          : "Satisfaction is measured when guests finish their visits."}
    </p>`;
}

function applyDailyRating(won) {
  const average = reviews.length
    ? reviews.reduce((sum, review) => sum + review.stars, 0) / reviews.length
    : null;
  const reviewed = average === null ? cafe.rating : cafe.rating * 0.6 + average * 0.4;
  const base = Math.round(reviewed * 100) / 100;
  cafe.rating =
    Math.round(Math.max(1, Math.min(5, base + (won ? missionRatingBonus : 0))) * 100) / 100;
  return Math.max(0, cafe.rating - base);
}

function showMission() {
  const mission = getMission();

  document.getElementById("missionDay").textContent = cafe.day;
  document.getElementById("missionTitle").textContent = mission.title;
  document.getElementById("missionDescription").textContent = mission.description;

  document.getElementById("missionGoals").innerHTML = missionGoalDefinitions(mission)
    .map(
      (goal) =>
        `<li><strong>${goal.prefix}${goal.target}${goal.suffix}</strong><span>${esc(
          goal.label
        )}</span></li>`
    )
    .join("");

  document.getElementById("missionHint").textContent = `${mission.hint}${
    cafe.day > 3 ? " Targets rise every three days." : ""
  }`;

  const trend = getTrend();
  document.getElementById("trendTitle").textContent = trend.title;
  document.getElementById("trendText").textContent = `${
    trend.blurb
  } Neighbourhood rating: ★ ${cafe.rating.toFixed(1)}.`;
}

// SCREENS AND SHOP

function showScreen(name) {
  if (cafe.lives <= 0 && ["scenario", "setup", "play"].includes(name)) name = "gameOver";
  const nextScreen = document.getElementById(name);
  if (!nextScreen) {
    console.error(`Screen "${name}" does not exist.`);
    return;
  }

  document.querySelectorAll(".screen").forEach((screen) => {
    screen.classList.remove("active");
  });

  nextScreen.classList.add("active");
  audioScreen = name;
  renderAudioButtons();
  syncCafeAudio();
  window.scrollTo({ top: 0, behavior: "instant" });

  if (name === "scenario") {
    showMission();
    renderResumeOption();
  }
  if (name === "setup") updateSetup();
  if (name === "gameOver") renderKeepsakes();
  renderLives();
}

function buyUpgrade(item, cost) {
  if (!["tables", "wifi", "sound"].includes(item)) return;

  if (cafe.budget < cost) {
    document.getElementById("message").textContent = "Not enough money!";
    return;
  }

  if (item === "tables" && cafe.tables >= 6) {
    document.getElementById("message").textContent = "No room for more tables!";
    return;
  }

  if (["wifi", "sound"].includes(item) && cafe[item] >= 3) {
    document.getElementById("message").textContent = "Maximum level reached!";
    return;
  }

  cafe.budget -= cost;
  cafe[item]++;

  saveGame();
  updateSetup();

  document.getElementById("message").textContent = "Upgrade purchased!";
}

function updateSetup() {
  renderSetupMission();
  renderShiftPlanner();
  renderSpecialCards();
  document.getElementById("budget").textContent = cafe.budget;
  document.getElementById("staffCount").textContent = cafe.staff.length;
  const hire = document.getElementById("hireButton");
  hire.disabled = cafe.staff.length >= 3 || cafe.budget < 60;
  hire.dataset.state =
    cafe.staff.length >= 3 ? "full" : hire.disabled ? "unaffordable" : "available";
  document.getElementById("staffPrice").textContent = cafe.staff.length >= 3 ? "Full" : "$60";
  const candidate = nextHire();
  document.getElementById("shopBaristaName").textContent = candidate
    ? `Hire ${candidate.name}`
    : "Team complete";
  document.getElementById("shopBaristaTraits").textContent = candidate
    ? "$4 / shift · " + describeStaff(candidate)
    : "Everyone is hired";
  hire.setAttribute(
    "aria-label",
    !candidate
      ? "Staff limit reached"
      : `Hire ${candidate.name} for 60 dollars; ${describeStaff(candidate)}${
          cafe.budget < 60 ? "; insufficient funds" : ""
        }`
  );

  ["tables", "wifi", "sound"].forEach((item) => {
    document.getElementById(item).textContent = cafe[item];
  });

  document.getElementById("price").value = cafe.price;
  document.getElementById("music").value = cafe.music;
  document.getElementById("priceValue").textContent = cafe.price;
  document.getElementById("musicValue").textContent = cafe.music;

  document.querySelectorAll("[data-upgrade]").forEach((button) => {
    const item = button.dataset.upgrade;
    const maximum = item === "tables" ? 6 : 3;
    const atMaximum = cafe[item] >= maximum;
    button.disabled = atMaximum || cafe.budget < Number(button.dataset.cost);
    document.getElementById(`${item}Price`).textContent = atMaximum
      ? "Full"
      : `$${button.dataset.cost}`;
    button.dataset.state = atMaximum ? "full" : button.disabled ? "unaffordable" : "available";
  });
  document.getElementById("specialKind").value = cafe.special.kind;
  document.getElementById("specialPrice").value = cafe.special.price;
  document.getElementById("specialLimit").value = cafe.special.limit;
  document.getElementById("specialPrice").disabled = cafe.special.kind === "none";
  document.getElementById("specialLimit").disabled = cafe.special.kind === "none";
  document.getElementById("specialDescription").textContent =
    cafe.special.kind === "quick"
      ? "Guests leave 3s after service."
      : cafe.special.kind === "pastry"
        ? "Uses 1 pastry · +5 mood · longer visits."
        : "";
  document.getElementById("setupSupplies").innerHTML = supplyMarkup(true);
  document.getElementById("shopStockSummary").textContent =
    `${cafe.stock.cups} cups · ${cafe.stock.milk} milk · ${cafe.stock.pastries} pastries`;
  document.getElementById("shopSpecialSummary").textContent =
    cafe.special.kind === "none"
      ? "Usual menu"
      : `${cafe.special.kind === "quick" ? "Espresso" : "Coffee + pastry"} · $${
          cafe.special.price
        }`;
  document.getElementById("shopTableSeats").textContent =
    cafe.tables < 6 ? `${tableArtwork(cafe.tables).chairs.length} seats next` : "All placed";
  updateTradeoffPreview();
  updateSetupPreview();
}

document.getElementById("price").oninput = function () {
  cafe.price = Number(this.value);
  saveGame();
  updateSetup();
};

document.getElementById("music").oninput = function () {
  cafe.music = Number(this.value);
  saveGame();
  updateSetup();
};

// CUSTOMER TYPES

const customerTypes = {
  student: {
    color: "#90a8bb",
    stay: 11,
    patience: 18,
    noiseTolerance: 4,
    priceAdjustment: -1,
    priceComfort: 3.8,
    priceSpread: 0.9
  },
  social: {
    color: "#d99c88",
    stay: 9,
    patience: 16,
    noiseTolerance: 9,
    priceAdjustment: 0,
    priceComfort: 7,
    priceSpread: 1.2
  },
  regular: {
    color: "#d6b274",
    stay: 8,
    patience: 20,
    noiseTolerance: 6,
    priceAdjustment: 0,
    priceComfort: 9,
    priceSpread: 1.25
  }
};

// All scene positions use the room's original proportions, independent of screen DPI.
const sceneSize = { width: 1000, height: 542 };
// Staggered furniture groups leave a central service aisle and the door clear.
// Small variations give each café its own arrangement, saved across reloads.
const layoutAnchors = [
  { x: 195, y: 235 },
  { x: 765, y: 410 },
  { x: 470, y: 385 },
  { x: 450, y: 238 },
  { x: 690, y: 270 },
  { x: 210, y: 390 }
];
function tableFootprint(position, index) {
  const art = typeof index === "object" ? index : tableArtwork(index);
  const parts = [
    {
      x: -art.width / 2,
      y: -12,
      w: art.width,
      h: (art.width * sceneAssets[art.name].crop[3]) / sceneAssets[art.name].crop[2]
    },
    ...art.chairs.map((chair) => ({
      x: chair.x,
      y: chair.y,
      w: chair.width,
      h:
        (chair.width * sceneAssets[chair.asset || "chair"].crop[3]) /
        sceneAssets[chair.asset || "chair"].crop[2]
    }))
  ];
  return {
    left: position.x + Math.min(...parts.map((p) => p.x)),
    right: position.x + Math.max(...parts.map((p) => p.x + p.w)),
    top: position.y + Math.min(...parts.map((p) => p.y)),
    bottom: position.y + Math.max(...parts.map((p) => p.y + p.h))
  };
}
function validTableLayout(positions) {
  if (
    !Array.isArray(positions) ||
    positions.length !== 6 ||
    positions.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))
  )
    return false;
  const bounds = positions.map(tableFootprint);
  return bounds.every(
    (a, i) =>
      a.left >= 85 &&
      a.right <= 880 &&
      a.top >= 190 &&
      a.bottom <= 500 &&
      // The upper-right floor belongs to the counter and entrance.
      !(a.right > 365 && a.left < 765 && a.top < 225) &&
      !(a.right > 800 && a.top < 300) &&
      bounds
        .slice(i + 1)
        .every(
          (b) =>
            a.right + 18 <= b.left ||
            b.right + 18 <= a.left ||
            a.bottom + 18 <= b.top ||
            b.bottom + 18 <= a.top
        )
  );
}
function createTableLayout(random = Math.random) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const positions = layoutAnchors.map((p) => ({
      x: p.x + Math.round((random() - 0.5) * 24),
      y: p.y + Math.round((random() - 0.5) * 8)
    }));
    if (validTableLayout(positions)) return positions;
  }
  return layoutAnchors.map((p) => ({ ...p }));
}
// Initialized after asset metadata, used by every scene and interaction.
let tablePositions;

const entrance = { x: 820, y: 238 };
// Use the machine already painted into the room; overlaying another duplicates it.
const coffeeMachineArea = { x: 475, y: 67, width: 98, height: 57 };

function tableArtwork(index) {
  // These drawings depict different shapes. Matching their leg height gives
  // both styles the same floor line without stretching either illustration.
  return index % 2
    ? {
        name: "smallTable",
        width: 105,
        seat: { x: -66, y: 12 },
        chairs: [
          { x: -94, y: -7, width: 56 },
          { x: 40, y: -7, width: 56, mirrored: true }
        ]
      }
    : {
        name: "table",
        width: 180,
        seat: { x: -45, y: -27 },
        chairs: [
          { x: -85, y: -44, width: 54 },
          { x: -15, y: -44, width: 54 },
          { x: -40, y: 15, width: 56, foreground: true, asset: "chairBack" },
          { x: 30, y: 11, width: 56, foreground: true, asset: "chairBack" }
        ]
      };
}

// Measured alpha bounds, with a pixel of padding to retain the outline.
const sceneAssets = {
  room: { file: "scene.png", crop: [18, 159, 1416, 767] },
  table: { file: "table.png", crop: [179, 477, 904, 481] },
  smallTable: { file: "smallTable.png", crop: [313, 399, 665, 613] },
  chair: { file: "chair.png", crop: [284, 119, 661, 1051] },
  chairBack: { file: "chair-back.png", crop: [106, 143, 784, 1309] },
  student: { file: "student.png", character: true, crop: [604, 134, 603, 1775] },
  social: { file: "social.png", character: true, crop: [659, 151, 558, 1740] },
  regular: { file: "regular.png", character: true, crop: [787, 106, 489, 1836] },
  regular2: { file: "regular2.png", character: true, crop: [748, 123, 535, 1809] },
  socialBack: { file: "social-back.png", character: true, crop: [456, 92, 335, 1104] },
  studentBack: { file: "student-back.png", character: true, crop: [284, 40, 454, 1469] },
  regularBack: { file: "regular-back.png", character: true, crop: [472, 57, 289, 1143] },
  regular2Back: { file: "regular2-back.png", character: true, crop: [462, 62, 307, 1133] },
  barista: { file: "Barista1.png", character: true, crop: [843, 163, 486, 1684] },
  barista2: { file: "barista2.png", character: true, crop: [777, 155, 473, 1744] },
  baristaKai: {
    file: "barista2.png",
    character: true,
    crop: [777, 155, 473, 1744]
  },
  manager: { file: "Manager.png", character: true, crop: [795, 150, 469, 1760] }
};

// Purpose-drawn poses share their source sheets. Seat and foot anchors keep
// different silhouettes aligned without stretching or cutting up their anatomy.
const seatedArtwork = {
  student: [110, 12, 253, 444],
  social: [548, 21, 252, 432],
  regular: [997, 10, 234, 445],
  regular2: [1443, 19, 231, 437],
  studentBack: [118, 474, 248, 408],
  socialBack: [551, 481, 252, 399],
  regularBack: [999, 470, 232, 412],
  regular2Back: [1446, 479, 230, 405]
};
for (const [name, crop] of Object.entries(seatedArtwork)) {
  sceneAssets[`${name}Seated`] = {
    file: "guests-seated.png",
    crop,
    character: true,
    optional: true,
    anchorX: 0.34,
    anchorY: name.endsWith("Back") ? 0.74 : 0.7
  };
}
// Rectangular tables need guests looking across the table, not sideways.
// Side-facing artwork remains exclusive to the two-person round tables.
const tableSeatedArtwork = {
  student: [133, 15, 182, 432],
  social: [561, 22, 202, 425],
  regular: [1018, 7, 167, 440],
  regular2: [1463, 16, 178, 432],
  studentBack: [130, 464, 186, 419],
  socialBack: [564, 471, 197, 412],
  regularBack: [1025, 460, 163, 423],
  regular2Back: [1461, 467, 184, 417]
};
for (const [name, crop] of Object.entries(tableSeatedArtwork)) {
  sceneAssets[`${name}TableSeated`] = {
    file: "guests-seated-table.png",
    crop,
    character: true,
    optional: true,
    anchorX: 0.5,
    anchorY: name.endsWith("Back") ? 0.76 : 0.7
  };
}

// Align the occupied chair artwork with the height of the empty chair.
const occupiedSeatArtwork = {
  student: [121, 14, 300, 707],
  social: [643, 20, 300, 701],
  regular: [1181, 12, 307, 709],
  regular2: [1738, 17, 305, 704]
};
for (const [name, crop] of Object.entries(occupiedSeatArtwork)) {
  sceneAssets[`${name}Occupied`] = {
    file: "occupied-seats.png",
    crop,
    character: true,
    optional: true,
    chairTop: (286 - crop[1]) / crop[3]
  };
}

const staffActionArtwork = [
  [
    [48, 23, 209, 475],
    [306, 24, 183, 475],
    [561, 23, 175, 475],
    [814, 23, 158, 476]
  ],
  [
    [61, 523, 191, 485],
    [299, 528, 190, 481],
    [576, 523, 160, 485],
    [831, 525, 144, 483]
  ],
  [
    [53, 1044, 205, 482],
    [296, 1041, 202, 486],
    [569, 1042, 172, 484],
    [822, 1043, 148, 484]
  ]
];
const staffFootAnchors = [
  [139, 369, 647, 903],
  [132, 365, 644, 900],
  [130, 362, 642, 895]
];
for (const [row, name] of ["barista", "barista2", "manager"].entries()) {
  for (const [column, kind] of ["carry", "clean", "repair", "order"].entries()) {
    const crop = staffActionArtwork[row][column];
    const asset = {
      file: "staff-actions.png",
      crop,
      character: true,
      optional: true,
      anchorX: (staffFootAnchors[row][column] - crop[0]) / crop[2],
      // Tray centre, relative to the cropped artwork; cups are still live orders.
      trayX: (row === 0 ? 204 : row === 1 ? 196 : 202) - crop[0],
      trayY: (row === 0 ? 205 : row === 1 ? 706 : 1225) - crop[1],
      sourceHeight: crop[3],
      sourceWidth: crop[2]
    };
    sceneAssets[`${name}Work${kind}`] = asset;
    if (name === "barista2") sceneAssets[`baristaKaiWork${kind}`] = { ...asset };
  }
}

tablePositions =
  cafe.tableLayoutVersion === 2 && validTableLayout(cafe.tableLayout)
    ? cafe.tableLayout
    : createTableLayout();
cafe.tableLayout = tablePositions;
cafe.tableLayoutVersion = 2;
saveGame();

for (const [name, asset] of Object.entries({
  wifiUpgrade: { file: "room-wifi-router.png", crop: [141, 102, 230, 136], optional: true },
  soundUpgrade: { file: "room-acoustic-panel.png", crop: [59, 32, 183, 448], optional: true }
}))
  sceneAssets[name] = asset;

// Follow the trouser seam from the upper legs to the gap between the shoes.
const walkingArtwork = {
  student: [
    [978, 1200],
    [964, 1450],
    [927, 1670],
    [939, 1750],
    [932, 1820],
    [942, 1909]
  ],
  social: [
    [988, 1190],
    [980, 1440],
    [958, 1625],
    [980, 1690],
    [967, 1750],
    [990, 1805],
    [1002, 1891]
  ],
  regular: [
    [974, 1210],
    [990, 1410],
    [1010, 1600],
    [1043, 1730],
    [1035, 1810],
    [1024, 1880],
    [1024, 1942]
  ],
  regular2: [
    [1032, 1210],
    [1025, 1430],
    [1001, 1650],
    [1022, 1730],
    [1011, 1790],
    [1035, 1860],
    [1040, 1932]
  ],
  barista: [
    [1052, 1290],
    [1068, 1450],
    [1087, 1620],
    [1103, 1725],
    [1110, 1847]
  ],
  barista2: [
    [1004, 1320],
    [1003, 1530],
    [996, 1750],
    [1004, 1899]
  ],
  manager: [
    [1000, 1200],
    [1016, 1410],
    [1038, 1640],
    [1050, 1780],
    [1060, 1910]
  ],
  baristaWorkcarry: [
    [136, 354],
    [132, 410],
    [130, 465],
    [130, 498]
  ],
  barista2Workcarry: [
    [130, 856],
    [129, 910],
    [130, 970],
    [130, 1008]
  ],
  managerWorkcarry: [
    [135, 1310],
    [130, 1410],
    [128, 1490],
    [128, 1526]
  ]
};
walkingArtwork.baristaKai = walkingArtwork.barista2;
walkingArtwork.baristaKaiWorkcarry = walkingArtwork.barista2Workcarry;
for (const [name, points] of Object.entries(walkingArtwork)) {
  const asset = sceneAssets[name],
    [x, y, width, height] = asset.crop;
  asset.walkBoundary = points.map(([px, py]) => [(px - x) / width, (py - y) / height]);
}

function prepareWalkingLayers(asset) {
  if (!asset.walkBoundary) return;
  const boundary = asset.fallback
    ? [
        [0.5, 0.7],
        [0.5, 1]
      ]
    : asset.walkBoundary;
  const seam = boundary[0][1];
  const overlap = 0.025;
  const width = asset.image.width,
    fullHeight = asset.image.height;
  const height = fullHeight * (1 - seam + overlap);
  const layers = [-1, 1].map((side) => {
    const layer = document.createElement("canvas");
    layer.width = width;
    layer.height = Math.ceil(height);
    const context = layer.getContext("2d");
    const edge = side < 0 ? 0 : width;
    context.beginPath();
    context.moveTo(edge, 0);
    context.lineTo(boundary[0][0] * width, 0);
    for (const [x, y] of boundary) context.lineTo(x * width, (y - seam + overlap) * fullHeight);
    context.lineTo(boundary.at(-1)[0] * width, layer.height);
    context.lineTo(edge, layer.height);
    context.closePath();
    context.clip();
    context.drawImage(
      asset.image,
      0,
      fullHeight * (seam - overlap),
      width,
      height,
      0,
      0,
      width,
      height
    );
    return layer;
  });
  asset.walkLayers = { seam, overlap, split: boundary[0][0], height, layers };
}

// Cache cropped sprites at scene resolution; source PNGs remain untouched.
// Explicit bounds also work when index.html is opened through a file URL.
function prepareCharacterAsset(asset) {
  const sprite = document.createElement("canvas");
  sprite.height = 384;
  sprite.width = Math.round((384 * asset.crop[2]) / asset.crop[3]);
  sprite.getContext("2d").drawImage(asset.image, ...asset.crop, 0, 0, sprite.width, sprite.height);
  asset.image = sprite;
  asset.crop = [0, 0, sprite.width, sprite.height];
  prepareWalkingLayers(asset);
}

// A missing portrait should not prevent opening the café.
function fallbackCharacter(asset) {
  const sprite = document.createElement("canvas");
  sprite.width = 128;
  sprite.height = 384;
  const context = sprite.getContext("2d");
  const back = asset.file.includes("-back");
  context.fillStyle = "#49372e";
  context.fillRect(34, 260, 24, 119);
  context.fillRect(70, 260, 24, 119);
  context.fillStyle = "#7c8758";
  context.beginPath();
  context.roundRect(15, 112, 98, 175, 25);
  context.fill();
  context.fillStyle = back ? "#62432f" : "#ddb48e";
  context.beginPath();
  context.ellipse(64, 60, 48, 58, 0, 0, Math.PI * 2);
  context.fill();
  if (!back) {
    context.fillStyle = "#49372e";
    for (const x of [48, 80]) {
      context.beginPath();
      context.arc(x, 60, 4, 0, Math.PI * 2);
      context.fill();
    }
    context.beginPath();
    context.arc(64, 80, 12, 0, Math.PI);
    context.stroke();
  }
  asset.image = sprite;
  asset.crop = [0, 0, 128, 384];
  asset.fallback = true;
  prepareWalkingLayers(asset);
}

const failedAssets = [];
const assetsReady = Promise.all(
  Object.values(sceneAssets).map(
    (asset) =>
      new Promise((resolve) => {
        const fail = (error) => {
          if (asset.optional) asset.image = null;
          else if (asset.character) fallbackCharacter(asset);
          else failedAssets.push(asset.file);
          console.warn(`Artwork unavailable: ${asset.file}`, error || "Using fallback");
          resolve();
        };
        asset.image = new Image();
        asset.image.onload = () => {
          try {
            if (asset.character) prepareCharacterAsset(asset);
            resolve();
          } catch (error) {
            fail(error);
          }
        };
        asset.image.onerror = () => fail();
        asset.image.src = `assets/${asset.file}`;
      })
  )
);

// GAME VARIABLES

const canvas = document.getElementById("cafeCanvas");
const ctx = canvas.getContext("2d");

let customers = [];
let dirtyTables = [];

let focus = { kind: "none", id: null };
let previewTable = null;
let counterTab = "supplies";
let hoveredTable = null;
let quietTable = null;
let walkInsHeldFor = 0;
let walkInHoldCooldown = 0;
let guestDrag = null;
let suppressCanvasClick = false;
let floatingNotes = [];
let actionEffects = [];
let paused = false;
let gameSpeed = 0.65;
let waitingParties = [];
let partyNumber = 0;
let running = false;
let startingDay = false;
let timeLeft = 60;
let spawnTimer = 0;
let lastFrame = 0;
let animationFrameId = null;
let customerNumber = 0;
const names = [
  "Ana",
  "Leo",
  "Mara",
  "Sam",
  "Iris",
  "Theo",
  "Noor",
  "Jules",
  "Pia",
  "Omar",
  "Lena",
  "Hugo",
  "Yara",
  "Ben",
  "Zoe",
  "Eli"
];
let links = []; // live customer-to-customer effects, drawn in the room
let seenLinks = new Set();
let recentEvents = [];
let story = []; // cause-and-effect lines for the closing receipt
let emergenceClock = 0;
let neighbourEpisodes = new Map();
let neighbourCooldowns = new Map();
let neighbourReactions = new Map();
let connectionFlashes = new Map();
let emergenceMoments = new Map();
let neighbourRelief = new Map();
let neighbourExposure = new Map();
const reducedSceneMotion =
  window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || false;

let visitors = 0;
let sales = 0;
let noise = 0;
let selectedCustomer = null;

let tickets = []; // orders: queued -> brewing -> ready -> carried
let staff = []; // today's working baristas
let stock = { ...cafe.stock };
let dailySpecial = null;
let managerTask = null;
let managerActor = {};
let deliveries = [];
let problems = [];
let operationNumber = 0;
let nextProblemIn = 12;
let problemSequence = 0;
let operationsStats = {
  restockCost: 0,
  specialSales: 0,
  specialSold: 0,
  trayServed: 0,
  fixed: 0,
  waste: 0,
  repeatSold: 0,
  repeatSales: 0
};

// Outcome counters
let outcomes;
let effects;
let arrivals;
let satisfactionTotal;
let completedVisits;
let customerSpending = {};
let activeDayMission = null;
let missionStats = freshMissionStats();
let reputationAtOpening = { ...cafe.rep };

// --------------------
// START THE DAY
// --------------------

async function startDay() {
  if (cafe.lives <= 0) {
    showScreen("gameOver");
    return;
  }
  if (running || startingDay) return;
  if (cafe.activeShift) {
    await resumeDay();
    return;
  }
  if (payrollTotal() > cafe.budget) {
    document.getElementById("message").textContent =
      "Choose fewer baristas in Today’s team, or work a solo shift.";
    return;
  }
  startingDay = true;
  document.getElementById("message").textContent = "Preparing the café artwork…";
  await assetsReady;
  startingDay = false;
  if (failedAssets.length > 0) {
    document.getElementById("message").textContent = `Could not load: ${failedAssets.join(
      ", "
    )}. Reload the page to try again.`;
    return;
  }
  document.getElementById("message").textContent = "";
  if (animationFrameId !== null) cancelAnimationFrame(animationFrameId);
  closeSceneDrawer();
  activeDayMission = buildDailyMission();
  reputationAtOpening = { ...cafe.rep };
  missionStats = freshMissionStats();

  customers = [];
  cancelGuestDrag();
  dirtyTables = [];
  waitingParties = [];
  focus = { kind: "none", id: null };
  counterTab = "supplies";
  hoveredTable = null;
  quietTable = null;
  walkInsHeldFor = 0;
  walkInHoldCooldown = 0;
  previewTable = null;
  floatingNotes = [];
  actionEffects = [];
  document.getElementById("focusControls").dataset.key = "";
  document.querySelector(".more-actions").open = false;
  partyNumber = 0;
  paused = false;
  gameSpeed = 0.65;
  renderPauseButton();
  document.getElementById("speedControl").value = "0.65";

  timeLeft = 60;
  spawnTimer = 0;
  visitors = 0;
  sales = 0;
  noise = 0;
  selectedCustomer = null;
  customerNumber = 0;
  links = [];
  seenLinks = new Set();
  story = [];
  recentEvents = [];
  emergenceClock = 0;
  neighbourEpisodes.clear();
  neighbourCooldowns.clear();
  neighbourReactions.clear();
  connectionFlashes.clear();
  emergenceMoments.clear();
  neighbourRelief.clear();
  neighbourExposure.clear();

  tickets = [];
  stock = { ...cafe.stock };
  dailySpecial = {
    ...cafe.special,
    active: cafe.special.kind !== "none",
    remaining: cafe.special.limit,
    sold: 0
  };
  managerTask = null;
  managerActor = {};
  deliveries = [];
  problems = [];
  operationNumber = 0;
  nextProblemIn = cafe.successfulShifts === 0 ? 24 : 12;
  problemSequence = 0;
  operationsStats = {
    restockCost: 0,
    specialSales: 0,
    specialSold: 0,
    trayServed: 0,
    fixed: 0,
    waste: 0,
    repeatSold: 0,
    repeatSales: 0
  };
  // Reserve wages before service so live purchases cannot spend staff pay.
  shiftPayroll = scheduledStaff().map((member) => ({ name: member.name, wage: staffWage(member) }));
  const wages = shiftPayroll.reduce((sum, item) => sum + item.wage, 0);
  cafe.budget -= wages;
  document.getElementById("shiftPaid").textContent = wages ? `Team paid · $${wages}` : "Solo shift";
  staff = scheduledStaff().map((m) => ({
    ...m,
    role: "counter",
    energy: 100,
    cd: 0,
    rest: 0,
    grumpy: false,
    askedBreak: false
  }));
  renderStaff();
  requests = [];
  reservations = [];
  liveAct = null;
  requestSeq = 0;
  nextRequestIn = 6;
  reviews = [];
  phaseIndex = -1;
  updatePhase(false);

  outcomes = {
    happy: 0,
    unhappy: 0,
    unserved: 0,
    turnedAway: 0
  };

  effects = {
    wifiVisitors: 0,
    priceRefusals: 0,
    noSeats: 0,
    noiseComplaints: 0,
    waterGiven: 0,
    moves: 0,
    interventions: 0,
    requestsAccepted: 0,
    requestsDeclined: 0,
    reservationsKept: 0,
    reservationsMissed: 0
  };

  arrivals = {
    student: 0,
    social: 0,
    regular: 0
  };

  satisfactionTotal = 0;
  completedVisits = 0;
  customerSpending = Object.fromEntries(
    Object.keys(customerTypes).map((type) => [type, { served: 0, guests: 0, revenue: 0 }])
  );

  document.getElementById("eventLog").innerHTML = "";
  renderPlayHeading();
  document.querySelectorAll("#play details").forEach((details) => {
    details.open = false;
  });

  document.getElementById("selectedCustomer").textContent = "None";

  running = true;
  showScreen("play");

  updateOrderStatus();
  renderInbox();
  renderBoard();
  renderWaiting();
  document.getElementById("actionFeedback").textContent = "Choose a waiting group to seat them.";
  updateLiveStats();
  drawCafe();
  addEvent("The doors are open. Staff handle drinks; choose a waiting group to seat them.");
  saveGame();

  lastFrame = performance.now();
  animationFrameId = requestAnimationFrame(gameLoop);
}

// --------------------
// LIVE EVENTS
// --------------------

function addEvent(message, warning = false) {
  recentEvents.unshift({ message, warning });
  recentEvents = recentEvents.slice(0, 8);
  document.getElementById("gameMessage").textContent = message;

  const log = document.getElementById("eventLog");
  const item = document.createElement("div");

  item.className = warning ? "event warning" : "event";
  item.textContent = message;

  log.prepend(item);

  // Keep only the newest eight messages
  while (log.children.length > 8) {
    log.lastChild.remove();
  }
}

// --------------------
// CUSTOMER ARRIVALS
// --------------------

function pickIdentity(type) {
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const pref = {
    student: ["tea", "espresso", "tea"],
    social: ["latte", "latte", "espresso"],
    regular: Object.keys(drinks)
  }[type].concat(getTrend().drinks);
  const here = customers.filter((c) => !["leaving", "gone"].includes(c.state)).map((c) => c.name);
  if (type === "regular") {
    const back = Object.entries(cafe.regulars).filter(([n, r]) => !here.includes(n) && r.mood > -2);
    if (back.length && Math.random() < 0.6) {
      const [name, r] = pick(back);
      return { name, drink: r.drink, usual: r.visits >= 2, returning: true };
    }
    const fresh = names.find((n) => !here.includes(n) && !cafe.regulars[n]);
    if (fresh) {
      const drink = pick(pref);
      cafe.regulars[fresh] = { drink, visits: 0, mood: 0 };
      return { name: fresh, drink };
    }
  }
  const free = names.filter((n) => !here.includes(n) && !cafe.regulars[n]);
  return { name: pick(free.length ? free : ["Guest"]), drink: pick(pref) };
}

function createCustomer() {
  if (walkInsHeldFor > 0) return;
  const choices = ["student", "social", "regular"];

  for (let i = 0; i < cafe.wifi * 2; i++) {
    choices.push("student");
  }

  if (liveAct) choices.push("social", "social", "social");
  pushBias(choices);

  if (cafe.music >= 7) {
    choices.push("social", "social", "social");
  }

  // Reputation and the room's current mix feed back into who walks in next
  for (const t of Object.keys(cafe.rep)) {
    for (let i = 0; i < Math.round(cafe.rep[t]); i++) choices.push(t);
  }
  customers
    .filter((c) => !["leaving", "gone"].includes(c.state))
    .forEach((c) => choices.push(c.type));

  if (specialAvailable())
    choices.push(
      ...(dailySpecial.kind === "quick"
        ? ["regular", "regular", "social"]
        : ["social", "social", "regular"])
    );
  const type = choices[Math.floor(Math.random() * choices.length)];

  const socialSizes = cafe.successfulShifts === 0 ? [2] : [2, 2, 3, 4];
  const size = pickOne(type === "social" ? socialSizes : [1, 1, 2]);
  visitors += size;
  arrivals[type] += size;

  if (type === "student" && cafe.wifi > 0) {
    effects.wifiVisitors++;
    addEvent("A student is interested in your café's Wi-Fi.");
  }

  // Each crowd weighs the advertised espresso price differently, across the
  // whole slider range. Actual usual-menu orders keep the student's $1 reduction.
  const menuQuote = drinkPrice("espresso", type);
  const quotedPrice = specialAvailable() ? Math.min(menuQuote, dailySpecial.price) : menuQuote;
  if (Math.random() < priceRefusalChance(type, quotedPrice)) {
    outcomes.turnedAway += size;
    effects.priceRefusals += size;
    addEvent(`A ${type} party declined the $${quotedPrice} advertised price.`, true);
    return;
  }

  if (waitingParties.length >= 4) {
    outcomes.turnedAway += size;
    effects.noSeats += size;
    addEvent("The entrance is full. A new party went elsewhere.", true);
    return;
  }
  const who = pickIdentity(type);
  waitingParties.push({ id: ++partyNumber, type, who, size, wait: 22 });
  cafeAudio.play("door");
  renderWaiting();
  addEvent(`${who.name}: party of ${size} at the door. Choose a table in the waiting list.`);
}

function seatCustomer(type, who, table, extra = {}) {
  const seat = tablePositions[table];
  const seatIndex = extra.seatIndex ?? 0;
  const seatOffset = seatOffsets(table)[seatIndex];
  const customer = {
    id: customerNumber++,
    name: who.name,
    drink: who.drink,
    usual: !!who.usual,
    type,
    table,
    seatIndex,
    partyId: extra.partyId ?? ++partyNumber,
    x: entrance.x,
    y: entrance.y,
    targetX: seat.x + seatOffset.x,
    targetY: seat.y + seatOffset.y,
    state: "walking",
    timer: 0,
    happiness: 75,
    patience: customerTypes[type].patience,
    outcomeRecorded: false,
    complaintMade: false,
    waterReceived: false,
    waterFeedback: 0,
    drinksServed: 0,
    visitLength: null,
    repeatAt: null,
    repeatConsidered: false,
    repeatPending: false,
    ...extra
  };
  customers.push(customer);
  return customer;
}

// --------------------
// COFFEE SERVICE
// --------------------

const drinks = {
  espresso: { brew: 2, bonus: 0 },
  latte: { brew: 4, bonus: 2 },
  tea: { brew: 2.5, bonus: -1 }
};
const slotCount = 2;
const hireable = [
  { name: "Rue", sprite: "barista2", speed: 0.8, sloppy: 0.05, warmth: 1.5 },
  { name: "Kai", sprite: "baristaKai", speed: 1.1, sloppy: 0.12, warmth: 0.7 }
];
const nextHire = () =>
  cafe.staff.length >= 3
    ? undefined
    : hireable.find((h) => !cafe.staff.some((m) => m.name === h.name));
function staffSprite(member) {
  return (
    member.sprite ||
    { Juno: "barista", Rue: "barista2", Kai: "baristaKai" }[member.name] ||
    "barista"
  );
}
const findCustomer = (id) => customers.find((c) => c.id === id);
const needsDrink = (c) =>
  !!c && (c.state === "waiting" || (c.state === "drinking" && c.repeatPending));
const drinkPrice = (drink, type = "regular") =>
  Math.max(1, cafe.price + drinks[drink].bonus + customerTypes[type].priceAdjustment);

function priceRefusalChance(type, price) {
  const traits = customerTypes[type];
  const chance = 1 / (1 + Math.exp(-(price - traits.priceComfort) / traits.priceSpread));
  return Math.max(0.02, Math.min(0.95, chance));
}

function visitDuration(customer) {
  if (customer.specialKind === "quick") return 3;
  const duration =
    customerTypes[customer.type].stay +
    getTrend().stay +
    (customer.specialKind === "pastry" ? 4 : 0) +
    (customer.type === "student" ? cafe.wifi * 3 : 0);
  return customer.type === "student" ? Math.min(20, duration) : duration;
}

function remainingVisit(customer) {
  return Math.max(0, (customer.visitLength ?? visitDuration(customer)) - customer.timer);
}

function considerStudentRefill(customer) {
  if (
    customer.type !== "student" ||
    customer.specialKind === "quick" ||
    customer.repeatConsidered ||
    customer.drinksServed < 1 ||
    customer.timer < customer.repeatAt
  )
    return;
  customer.repeatConsidered = true;
  // One optional follow-up, with enough time to prepare it before checkout.
  if (
    remainingVisit(customer) < 7 ||
    timeLeft < 8 ||
    customer.happiness < 55 ||
    Math.random() >= Math.min(0.85, 0.4 + cafe.wifi * 0.15)
  )
    return;
  customer.repeatPending = true;
  customer.drink = Math.random() < 0.75 ? "tea" : "espresso";
  addFloat(customer, `Another ${customer.drink} · ${Math.ceil(remainingVisit(customer))}s left`);
  addEvent(
    `${customer.name} would like another ${customer.drink}. Their original departure time stays the same.`
  );
}

function updateTradeoffPreview() {
  const labels = { student: "Students", social: "Social", regular: "Regulars" };
  document.getElementById("priceImpact").innerHTML = Object.keys(customerTypes)
    .map((type) => {
      const price = drinkPrice("espresso", type);
      const acceptance = Math.round((1 - priceRefusalChance(type, price)) * 100);
      return `<div><span>${labels[type]}</span><strong>$${price}</strong><small>~${acceptance}% enter</small></div>`;
    })
    .join("");
}

function updateOrderStatus() {
  updateCarryingBanner();
}

function takeOrder(customer, by) {
  if (by && (by.rest > 0 || by.assignment)) return false;
  if (!needsDrink(customer) || tickets.some((t) => t.id === customer.id)) return false;
  if (customer.usual && !customer.usualAsked) {
    customer.usualAsked = true;
    story.push(`${customer.name} asked for the usual.`);
  }
  const repeat = !!customer.repeatPending;
  let special = null;
  if (!repeat && specialAvailable() && !customer.usual && Math.random() < 0.65) {
    special = { kind: dailySpecial.kind, price: dailySpecial.price };
    dailySpecial.remaining--;
    customer.drink = "espresso";
    addFloat(customer, dailySpecial.kind === "quick" ? "Express special" : "Coffee + pastry");
  }
  tickets.push({
    id: customer.id,
    drink: customer.drink,
    state: "queued",
    timer: 0,
    price: special ? special.price : drinkPrice(customer.drink, customer.type),
    special,
    repeat
  });
  addEvent(`${by ? by.name + " took" : "You took"} ${customer.name}'s ${customer.drink} order.`);
  cafeAudio.play("order");
  updateOrderStatus();
  return true;
}

// Distinguish a broken machine from an order waiting for supplies.
function coffeeServiceStatus() {
  if (problems.some((p) => p.kind === "machine")) {
    return {
      state: "repair",
      label: "Machine stopped",
      detail: "Repair the coffee machine to resume brewing."
    };
  }
  const queued = tickets.filter((t) => t.state === "queued" && needsDrink(findCustomer(t.id)));
  if (queued.length && queued.every((t) => stockBlock(t))) {
    const missing = Object.keys(supplyPacks).filter((key) =>
      queued.some((t) => stock[key] < (drinkRecipe(t)[key] || 0))
    );
    return {
      state: "supplies",
      label: `Restock ${missing.join(" + ")}`,
      detail: `Orders need ${missing
        .map((key) => supplyPacks[key].name.toLowerCase())
        .join(" and ")}. Restock at the counter.`
    };
  }
  return {
    state: "ready",
    label: "Machine ready",
    detail: "Orders brew automatically when supplies are available."
  };
}

// Explicit player priority wins; otherwise serve first drinks and the most
// urgent deadlines before optional refills.
function nextServiceTicket(state, predicate = () => true) {
  return tickets
    .filter(
      (ticket) => ticket.state === state && needsDrink(findCustomer(ticket.id)) && predicate(ticket)
    )
    .sort((a, b) => {
      if (!!a.priority !== !!b.priority) return a.priority ? -1 : 1;
      if (!!a.repeat !== !!b.repeat) return a.repeat ? 1 : -1;
      const remaining = (ticket) => {
        const guest = findCustomer(ticket.id);
        return ticket.repeat ? remainingVisit(guest) : guest.patience - guest.timer;
      };
      return remaining(a) - remaining(b);
    })[0];
}

function startBrew() {
  if (
    problems.some((p) => p.kind === "machine") ||
    tickets.filter((t) => t.state === "brewing").length >= slotCount
  )
    return false;
  const t = nextServiceTicket("queued", (ticket) => !stockBlock(ticket));
  if (!t) return false;
  const recipe = drinkRecipe(t);
  for (const [key, amount] of Object.entries(recipe)) stock[key] -= amount;
  t.stockUsed = true;
  t.state = "brewing";
  t.timer = drinks[t.drink].brew;
  cafeAudio.play("brew");
  return true;
}

function updateTickets(dt) {
  tickets.forEach((t) => {
    if (t.state !== "brewing" || problems.some((p) => p.kind === "machine")) return;
    t.timer -= dt;
    if (t.timer <= 0) t.state = "ready";
  });
  while (startBrew()) {
    /* fill every free slot */
  }
  updateOrderStatus();
}

function useCoffeeMachine() {
  openFocus("machine");
}

function serve(customer, by) {
  if (by && (by.rest > 0 || by.assignment)) return;
  const ticket = tickets.find((t) => t.id === customer.id);
  if (
    !ticket ||
    !(by ? ["ready", "staff-carried"] : ["ready", "carried"]).includes(ticket.state) ||
    !needsDrink(customer)
  )
    return;
  const repeat = !!ticket.repeat;
  const origin = servingDrinkOrigin(ticket, customer, by);
  tickets = tickets.filter((t) => t !== ticket);
  customer.state = "drinking";
  const destination = tableDrinkPosition(customer);
  customer.drinkPlacedAt = emergenceClock + (reducedSceneMotion ? 0 : 0.48);
  if (reducedSceneMotion) cafeAudio.play("cup");
  queueActionEffect(
    "serve",
    {
      from: origin,
      fromScale: origin.scale,
      soundPlayed: reducedSceneMotion,
      to: destination,
      customerId: customer.id,
      drink: customer.drink
    },
    0.48
  );
  if (!repeat) {
    customer.waited = customer.timer;
    customer.timer = 0;
    const party = partyOf(customer);
    if (!party.some((guest) => guest.partyServiceStarted)) {
      party.forEach((guest) => {
        guest.partyServiceStarted = true;
        if (guest.id !== customer.id && ["walking", "waiting"].includes(guest.state))
          guest.patience += 3;
      });
    }
  }
  customer.repeatPending = false;
  customer.drinksServed++;

  let boost = repeat ? 5 : 15;
  let tip = 0;
  if (by && Math.random() < staffMistakeChance(by)) {
    boost = -10;
    customer.cause = `${by.name} got the order wrong`;
    story.push(`${by.name} mixed up ${customer.name}'s order.`);
    addEvent(`${by.name} mixed up ${customer.name}'s order.`, true);
  } else {
    if (by) boost += by.warmth * 4;
    const reg = cafe.regulars[customer.name];
    if (reg && reg.drink === customer.drink && reg.visits >= 2) {
      boost += 5;
      tip = 1;
      customer.boost = "they got their usual";
    }
  }
  customer.happiness = Math.max(0, Math.min(100, customer.happiness + boost));
  const revenue = (ticket.price ?? drinkPrice(customer.drink, customer.type)) + tip;
  if (!repeat) {
    customer.specialKind = ticket.special?.kind || null;
    customer.visitLength = visitDuration(customer);
    customer.repeatAt = 4 + Math.random() * 2;
  }
  if (ticket.special) {
    dailySpecial.sold++;
    operationsStats.specialSold++;
    operationsStats.specialSales += revenue;
    if (ticket.special.kind === "pastry")
      customer.happiness = Math.min(100, customer.happiness + 5);
  }
  if (repeat) {
    operationsStats.repeatSold++;
    operationsStats.repeatSales += revenue;
  }
  if (!by && ticket.state === "carried") operationsStats.trayServed++;
  sales += revenue;
  customerSpending[customer.type].served++;
  if (!repeat) customerSpending[customer.type].guests++;
  customerSpending[customer.type].revenue += revenue;
  addFloat(customer, `+$${revenue} ✓`);
  addEvent(
    `${by ? by.name + " served" : "You served"} ${customer.name}${
      repeat ? " another drink" : ""
    }. +$${revenue}${repeat ? "; departure unchanged" : ""}`
  );
  updateOrderStatus();
  updateCustomerControls();
}

function deliverCoffee(customer) {
  if (managerTask) {
    managerFeedback("Finish your current task before delivering the tray.");
    return;
  }
  const ticket =
    tickets.find((t) => t.state === "carried" && t.id === customer.id) || carriedTickets()[0];
  if (!ticket || !needsDrink(customer)) return;
  if (ticket.id !== customer.id) {
    const target = findCustomer(ticket.id);
    managerFeedback(
      `This is ${target ? target.name + "’s" : "another guest’s"} ${
        ticket.drink
      }. Follow the highlighted guest.`
    );
    return;
  }
  serve(customer, null);
  managerFeedback(`${customer.drink} delivered · ${customer.name} · T${customer.table + 1}`);
}

function cancelOrder(id) {
  const cancelled = tickets.find((t) => t.id === id);
  if (cancelled?.special && dailySpecial) dailySpecial.remaining++;
  if (cancelled?.stockUsed) operationsStats.waste++;
  if (tickets.some((t) => t.id === id && t.state === "carried")) {
    const customer = findCustomer(id);
    document.getElementById("actionFeedback").textContent = `${
      customer ? customer.name : "The guest"
    } left. Their carried drink was cleared.`;
  }
  tickets = tickets.filter((t) => t.id !== id);
  updateOrderStatus();
}

function describeStaff(m) {
  return [
    m.speed > 1.15 ? "fast" : m.speed < 0.9 ? "careful" : "steady",
    m.sloppy > 0.15 ? "sloppy" : "precise",
    m.warmth >= 1 ? "warm" : "",
    m.grumpy ? "grumpy" : ""
  ]
    .filter(Boolean)
    .join(", ");
}

function staffMistakeChance(member) {
  const energy = Number.isFinite(member.energy) ? Math.max(0, Math.min(100, member.energy)) : 100;
  const fatigue = Math.max(0, (60 - energy) / 60) * 0.3;
  return Math.max(
    0,
    Math.min(
      0.85,
      (Number.isFinite(member.sloppy) ? member.sloppy * 0.35 : 0) +
        fatigue +
        (member.grumpy ? 0.15 : 0)
    )
  );
}

function staffEnergyState(member) {
  return member.energy < 40 ? "low" : member.energy < 60 ? "tired" : "ready";
}

function updateStaffCard(member, index) {
  const card = document.getElementById(`staff-card-${index}`);
  if (card) {
    card.dataset.energy = staffEnergyState(member);
    card.dataset.resting = String(member.rest > 0);
  }
  const bar = document.getElementById(`st-e-${index}`);
  const chance = Math.round(staffMistakeChance(member) * 100);
  if (bar) {
    bar.value = member.energy;
    bar.setAttribute("aria-label", `${member.name}: ${Math.round(member.energy)}% energy`);
    bar.title = `${Math.round(member.energy)}% energy · ${chance}% mistake chance`;
  }
  const energy = document.getElementById(`staff-energy-${index}`);
  if (energy) {
    energy.textContent = `${Math.round(member.energy)}%`;
    energy.title = `${chance}% mistake chance; fatigue increases it below 60% energy`;
  }
  const task = document.getElementById(`staffTask-${index}`);
  if (task)
    task.textContent =
      member.rest > 0
        ? "On break"
        : member.scene?.moving
          ? member.job?.stage === "table" && member.job.kind === "deliver"
            ? "☕ Bringing drinks"
            : member.job || member.assignment
              ? "Walking to task"
              : "Returning to station"
          : member.assignment
            ? "Helping with a problem"
            : member.task || "Ready";
  const button = document.getElementById(`staff-rest-${index}`);
  if (button) {
    button.disabled = member.rest > 0 || !!member.assignment || member.energy >= 100;
    button.textContent =
      member.rest > 0
        ? `☕ ${Math.max(1, Math.ceil(member.rest))}s`
        : `Rest · ${staffBreakSeconds}s`;
    button.title = member.assignment
      ? "Finish the assigned task before resting"
      : member.rest > 0
        ? "Recovering energy; normal work resumes after the break"
        : member.energy >= 100
          ? "Fully rested"
          : `Recover up to ${staffBreakRecovery} energy over ${staffBreakSeconds}s`;
  }
}

function renderStaff() {
  document.getElementById("staffRow").innerHTML = staff
    .map(
      (member, index) =>
        /* HTML */ `<div id="staff-card-${index}" class="staff" data-energy="${staffEnergyState(
          member
        )}" data-resting="${member.rest > 0}"><b>${esc(
          member.name
        )} <span id="staff-energy-${index}" class="staff-energy"></span></b><small id="staffTask-${index}" title="${describeStaff(
          member
        )}"></small>` +
        /* HTML */ `<div class="staff-actions">
          <button
            onclick="toggleRole(${index})"
            title="Switch between counter and floor"
          >
            ${member.role === "counter" ? "Counter" : "Floor"}</button
          ><button
            id="staff-rest-${index}"
            class="staff-rest"
            onclick="restStaff(${index})"
          >
            Rest · ${staffBreakSeconds}s
          </button>
        </div>` +
        `<progress id="st-e-${index}" max="100" value="${member.energy}"></progress></div>`
    )
    .join("");
  staff.forEach(updateStaffCard);
}

function restStaff(index) {
  if (!running) return false;
  const member = staff[index];
  if (!member || member.rest > 0 || member.energy >= 100) return false;
  if (member.assignment) {
    managerFeedback(`${member.name} must finish the assigned task before resting.`);
    return false;
  }
  cancelStaffJob(member);
  member.rest = staffBreakSeconds;
  member.askedBreak = true;
  member.task = "On break";
  // A direct rest action answers any pending break request for this barista.
  const answered = requests.filter(
    (request) => request.kind === "break" && request.data.idx === index
  );
  requests = requests.filter((request) => !answered.includes(request));
  if (answered.length) {
    renderInbox();
    if (focus.kind === "request" && answered.some((request) => request.id === focus.id))
      openFocus("none");
  }
  renderStaff();
  managerFeedback(
    `${member.name} is resting for ${staffBreakSeconds}s. Energy recovers during the break.`
  );
  return true;
}

function toggleRole(index) {
  if (!running || !staff[index]) return;
  cancelStaffJob(staff[index]);
  staff[index].role = staff[index].role === "counter" ? "floor" : "counter";
  addEvent(`${staff[index].name} moves to the ${staff[index].role}.`);
  renderStaff();
}

function updateStaff(dt) {
  if (dt <= 0) return;
  staff.forEach((m, i) => {
    const task = document.getElementById(`staffTask-${i}`);
    if (m.rest > 0) {
      const restingTime = Math.min(dt, m.rest);
      m.energy = Math.min(100, m.energy + (restingTime * staffBreakRecovery) / staffBreakSeconds);
      m.rest = Math.max(0, m.rest - restingTime);
      if (m.rest <= 0.000001) {
        m.rest = 0;
        m.grumpy = false;
        m.askedBreak = false;
        m.cd = 0;
        m.task = "Ready";
        story.push(`${m.name} returned from a break with ${Math.round(m.energy)}% energy.`);
        addEvent(`${m.name} is rested and back on service.`);
      }
      updateStaffCard(m, i);
      return;
    }
    if (!m.job && !m.assignment) m.cd = Math.min(m.cd, staffDecisionInterval);
    m.cd -= dt * m.speed * (0.4 + (0.6 * m.energy) / 100);
    updateStaffCard(m, i);
    if (m.assignment) {
      if (task) task.textContent = m.scene?.moving ? "Walking to help" : "Helping with a problem";
      return;
    }
    if (m.job) {
      updateStaffJob(m, dt);
      updateStaffCard(m, i);
      return;
    }
    if (m.cd > 0) return;
    m.cd = staffDecisionInterval;
    const job = chooseStaffJob(m);
    if (job) {
      m.job = job;
      m.task =
        job.kind === "deliver"
          ? "Collecting drinks"
          : job.kind === "order"
            ? "Walking to take an order"
            : "Walking to clean";
    } else {
      const service = coffeeServiceStatus();
      m.task = service.state !== "ready" ? service.label : "Ready";
    }
    updateStaffCard(m, i);
  });
}

function hireStaff() {
  const msg = document.getElementById("message");
  const next = nextHire();
  if (!next) {
    msg.textContent = "Your team is full.";
    return;
  }
  if (cafe.budget < 60) {
    msg.textContent = "Not enough money!";
    return;
  }
  cafe.budget -= 60;
  cafe.staff.push({ ...next });
  saveGame();
  updateSetup();
  msg.textContent = `${next.name} joins the team.`;
}

// --------------------
// LIVE MANAGEMENT
// --------------------

document.getElementById("liveMusic").oninput = function () {
  cafe.music = Number(this.value);

  document.getElementById("liveMusicValue").textContent = cafe.music;

  saveGame();
  if (running) updateLiveStats();
};

document.getElementById("liveMusic").onchange = function () {
  if (running) {
    addEvent(`You changed the music volume to ${cafe.music}.`);
  }
};

function waterActionState(customer) {
  const party = customer ? partyOf(customer) : [];
  const waiting = party.filter((guest) => guest.state === "waiting");
  const targets = waiting.filter((guest) => !guest.waterReceived);
  let reason = "";
  if (!customer || !isSeated(customer)) reason = "Select a guest at the table first.";
  else if (!waiting.length) reason = "This party has already been served; no water is needed.";
  else if (managerTask) reason = "Finish your current task before bringing water.";
  else if (!targets.length) reason = "Water has already been given to these waiting guests.";
  else if (cafe.budget + sales < 2) reason = "You need $2 for a water jug.";
  return { waiting, targets, reason };
}

function updateCustomerControls() {
  const customer = customers.find(
    (c) => c.id === selectedCustomer && ["waiting", "drinking"].includes(c.state)
  );
  const controls = document.getElementById("customerControls");
  const showCustomer = !!customer && focus.kind === "customer";
  controls.hidden = !showCustomer;
  updateFocusPanel();
  if (!customer) {
    document.getElementById("selectedCustomer").textContent = "None";
    return;
  }

  document.getElementById("selectedCustomer").textContent = `${customer.name} · Table ${
    customer.table + 1
  } · ${Math.round(customer.happiness)}% mood`;
  updateManagerControls(customer);
  renderPartyOrders(customer);
  const waiting = customer.state === "waiting";
  const remaining = waiting
    ? Math.max(0, 1 - customer.timer / customer.patience)
    : customer.repeatPending
      ? remainingVisit(customer) / (customer.visitLength ?? visitDuration(customer))
      : 1;
  const meter = document.getElementById("selectedPatience");
  meter.value = Math.round(remaining * 100);
  meter.textContent = `${Math.round(remaining * 100)}%`;
  meter.hidden = !waiting && !customer.repeatPending;
  document.getElementById("patienceLabel").textContent = waiting
    ? `Patience · ${Math.round(remaining * 100)}%`
    : customer.repeatPending
      ? `Follow-up order · leaves in ${Math.ceil(remainingVisit(customer))}s`
      : `Enjoying their coffee · ${customer.drinksServed} served`;

  const water = waterActionState(customer);
  const button = document.getElementById("waterButton");
  button.hidden = water.waiting.length === 0;
  button.disabled = !!water.reason;
  const label = !water.targets.length ? "💧 Water given" : `💧 Water · T${customer.table + 1} · $2`;
  if (button.textContent !== label) button.textContent = label;
  button.title =
    water.reason ||
    `Refill patience for ${water.targets.length} waiting guest${
      water.targets.length === 1 ? "" : "s"
    }; once per guest`;
  const helped = water.waiting.filter((guest) => guest.waterFeedback > 0).length;
  const waterMessage = !water.waiting.length
    ? ""
    : managerTask
      ? water.reason
      : helped
        ? `Patience refilled for ${helped} waiting guest${helped === 1 ? "" : "s"}.`
        : water.reason ||
          `One jug helps ${water.targets.length} waiting guest${
            water.targets.length === 1 ? "" : "s"
          }.`;
  const waterStatus = document.getElementById("waterStatus");
  if (waterStatus.textContent !== waterMessage) waterStatus.textContent = waterMessage;
}

function offerWater() {
  if (!running) return;
  const customer = findCustomer(selectedCustomer);
  const water = waterActionState(customer);
  if (water.reason) {
    document.getElementById("waterStatus").textContent = water.reason;
    managerFeedback(water.reason);
    return;
  }
  sales -= 2;
  for (const guest of water.targets) {
    guest.timer = 0;
    guest.happiness = Math.min(100, guest.happiness + 20);
    guest.waterReceived = true;
    guest.waterFeedback = 2;
    addFloat(guest, "💧 Patience full");
  }
  effects.waterGiven += water.targets.length;
  // If the selected guest already has a drink, show the restored meter of
  // one of the friends the water actually helped.
  if (customer.state !== "waiting") openFocus("customer", water.targets[0].id);
  updateLiveStats();
  drawCafe();
  drawCustomers();
  managerFeedback(
    `Water for T${customer.table + 1}: ${water.targets.length} guest${
      water.targets.length === 1 ? "" : "s"
    } regained full patience. −$2`
  );
}

// --------------------
// COUNTER SUPPLIES, SPECIALS AND SMALL PROBLEMS
// --------------------
function specialDescription(kind) {
  return kind === "quick"
    ? "Express espresso: attracts a quicker crowd; guests finish 3s after service. Lower prices trade margin for turnover."
    : kind === "pastry"
      ? "Coffee + pastry: attracts social visitors; uses one pastry, gives +5 mood and adds up to 4s to the visit. Student visits still cap at 20s."
      : "No promotion. Your usual menu and visit lengths apply.";
}

function setDailySpecial() {
  const kind = document.getElementById("specialKind").value;
  if (!["none", "quick", "pastry"].includes(kind) || running) return;
  const changed = cafe.special.kind !== kind;
  cafe.special.kind = kind;
  cafe.special.price = changed
    ? kind === "pastry"
      ? 8
      : 4
    : Math.max(
        2,
        Math.min(12, Number(document.getElementById("specialPrice").value) || cafe.special.price)
      );
  cafe.special.limit = Math.max(
    1,
    Math.min(10, Math.floor(Number(document.getElementById("specialLimit").value) || 5))
  );
  saveGame();
  updateSetup();
}

function specialAvailable() {
  return !!dailySpecial?.active && dailySpecial.kind !== "none" && dailySpecial.remaining > 0;
}

function stopSpecial() {
  if (!running || !dailySpecial) return;
  dailySpecial.active = false;
  managerFeedback(
    "Special paused. Orders already promised keep their offer price; new guests use the usual menu."
  );
}

function drinkRecipe(ticket) {
  return {
    cups: 1,
    milk: ticket.drink === "latte" ? 1 : 0,
    pastries: ticket.special?.kind === "pastry" ? 1 : 0
  };
}

function stockBlock(ticket) {
  return Object.entries(drinkRecipe(ticket))
    .filter(([key, amount]) => stock[key] < amount)
    .map(([key]) => supplyPacks[key].name.toLowerCase())
    .join(" + ");
}

function supplyPending(key) {
  return (
    deliveries.some((d) => d.resource === key) ||
    (managerTask?.kind === "restock" && managerTask.resource === key)
  );
}

function restock(key, urgent = false, setup = false) {
  const pack = supplyPacks[key];
  if (!pack || (setup ? running : !running)) return;
  const inventory = setup ? cafe.stock : stock;
  const cost = pack.cost + (urgent && !setup ? 4 : 0);
  const funds = setup ? cafe.budget : cafe.budget + sales;
  if (inventory[key] + pack.amount > pack.max || (!setup && supplyPending(key))) return;
  if (funds < cost) {
    if (setup)
      document.getElementById("message").textContent = "Not enough money for that supply pack.";
    else managerFeedback("Not enough money for that supply pack.");
    return;
  }
  if (!setup && !urgent && managerTask) {
    managerFeedback("Finish your current task or use an urgent delivery.");
    return;
  }
  if (setup) {
    cafe.budget -= cost;
    inventory[key] += pack.amount;
    saveGame();
    updateSetup();
    document.getElementById("message").textContent = `${pack.name}: +${pack.amount}. −$${cost}`;
    return;
  }
  sales -= cost;
  operationsStats.restockCost += cost;
  const task = {
    id: ++operationNumber,
    kind: "restock",
    resource: key,
    cost,
    time: urgent ? 4 : pack.time,
    total: urgent ? 4 : pack.time
  };
  if (urgent) deliveries.push(task);
  else managerTask = task;
  managerFeedback(
    urgent
      ? `${pack.name} delivery ordered. Arrives in 4s; you stay free. −$${cost}`
      : `Restocking ${pack.name.toLowerCase()} for ${
          pack.time
        }s. You can still manage seating. −$${cost}`
  );
}

function supplyMarkup(setup = false) {
  const inventory = setup ? cafe.stock : stock;
  return Object.entries(supplyPacks)
    .map(([key, pack]) => {
      const full = inventory[key] + pack.amount > pack.max;
      const pending = !setup && supplyPending(key);
      const funds = cafe.budget + (setup ? 0 : sales);
      return /* HTML */ `<div
        class="supply-row visual-supply ${inventory[key] < 3 ? "stock-low" : ""}"
      >
        <div class="supply-art">
          <img
            src="assets/ui-${key}-painted.png"
            alt=""
          /><strong aria-label="${inventory[key]} ${pack.name}"
            >${inventory[key]}<small> / ${pack.max}</small></strong
          >
        </div>
        <div class="supply-caption">
          <strong>${pack.name}</strong
          ><meter
            min="0"
            max="${pack.max}"
            value="${inventory[key]}"
            low="3"
            optimum="${pack.max}"
            aria-label="${pack.name} stock"
          ></meter>
        </div>
        <div class="supply-actions">
          <button
            onclick="restock('${key}',false,${setup})"
            title="${setup
              ? "Buy"
              : `Restock in ${pack.time}s`}: ${pack.amount} ${pack.name.toLowerCase()} for $${pack.cost}"
            ${full || pending || funds < pack.cost || (!setup && managerTask) ? "disabled" : ""}
          >
            +${pack.amount} · $${pack.cost}
          </button>
          ${setup
            ? ""
            : /* HTML */ `<button
                onclick="restock('${key}',true)"
                title="Urgent delivery in 4 seconds"
                ${full || pending || funds < pack.cost + 4 ? "disabled" : ""}
              >
                ↗ $${pack.cost + 4}
              </button>`}
        </div>
        ${pending ? `<small id="delivery-${key}">On its way…</small>` : ""}
      </div>`;
    })
    .join("");
}

function carriedTickets() {
  return tickets.filter((t) => t.state === "carried");
}

function loadTray() {
  if (!running || managerTask) {
    if (running) managerFeedback("Finish your task before loading the tray.");
    return;
  }
  const space = trayCapacity - carriedTickets().length;
  const ready = tickets.filter((t) => t.state === "ready").slice(0, space);
  ready.forEach((t) => {
    t.state = "carried";
  });
  managerFeedback(
    ready.length
      ? `Loaded ${ready.length} drinks. Tray ${
          carriedTickets().length
        }/${trayCapacity}. Click a highlighted table to serve its drinks.`
      : "No tray space or ready drinks. Serve your tray first or wait for brewing."
  );
}

function deliverTrayToTable(table) {
  if (!running || managerTask) {
    if (running) managerFeedback("Finish your task before serving the tray.");
    return;
  }
  const ready = carriedTickets()
    .map((t) => findCustomer(t.id))
    .filter((c) => c?.table === table && needsDrink(c));
  if (!ready.length) return;
  ready.forEach((c) => serve(c, null));
  managerFeedback(
    `Served ${ready.length} tray drinks at T${table + 1}. ${
      carriedTickets().length
    } left on your tray.`
  );
}

function problemPosition(problem) {
  if (problem.kind === "machine")
    return { x: coffeeMachineArea.x + coffeeMachineArea.width / 2, y: coffeeMachineArea.y + 25 };
  if (problem.kind === "wifi") {
    const c = findCustomer(problem.customerId);
    return c ? { x: c.x + 26, y: c.y - 20 } : entrance;
  }
  return { x: tablePositions[problem.table].x + 45, y: tablePositions[problem.table].y + 45 };
}

function createProblem() {
  if (problems.length >= 2) return;
  const kinds = ["spill", "machine", "wifi"];
  for (let attempt = 0; attempt < kinds.length; attempt++) {
    const kind = kinds[(problemSequence + attempt) % kinds.length];
    if (problems.some((p) => p.kind === kind)) continue;
    let problem;
    if (kind === "wifi") {
      const c = cafe.wifi > 0 && customers.find((c) => c.type === "student" && isSeated(c));
      if (!c) continue;
      problem = {
        kind,
        customerId: c.id,
        title: `${c.name} needs Wi-Fi help`,
        detail: "Their mood slips while they cannot connect. Help them or send a staff member."
      };
    } else if (kind === "machine") {
      problem = {
        kind,
        title: "Coffee machine needs attention",
        detail:
          "Brewing has stopped. Ready drinks can still be served. Fix it yourself or take a barista off service."
      };
    } else {
      const occupied = [...new Set(customers.filter(isSeated).map((c) => c.table))];
      if (!occupied.length) continue;
      const table = pickOne(occupied);
      problem = {
        kind,
        table,
        title: `Spill at T${table + 1}`,
        detail:
          "The spill blocks new seating and bothers guests already at this table. Wipe it yourself or send someone."
      };
    }
    problems.push({ ...problem, id: ++operationNumber });
    problemSequence = (kinds.indexOf(kind) + 1) % kinds.length;
    addEvent(problem.title, true);
    return;
  }
}

function handleProblem(id, delegate = false) {
  if (!running) return;
  const problem = problems.find((p) => p.id === id);
  if (!problem || problem.assigned) return;
  if (delegate) {
    const worker = staff.find((m) => m.rest <= 0 && !m.assignment);
    if (!worker) {
      managerFeedback("No available staff. Handle it yourself or wait for a break to end.");
      return;
    }
    cancelStaffJob(worker);
    worker.assignment = { problemId: id, time: 7, total: 7 };
    problem.assigned = worker.name;
    renderStaff();
    managerFeedback(
      `${worker.name} is handling the problem for 7s and is unavailable for normal service.`
    );
  } else {
    if (managerTask) {
      managerFeedback("Finish your current task or delegate this one.");
      return;
    }
    managerTask = { id: ++operationNumber, kind: "problem", problemId: id, time: 4, total: 4 };
    problem.assigned = "You";
    managerFeedback(
      problem.kind === "spill"
        ? "Cleaning the spill · 4s. You can still manage seating."
        : "You are handling the problem for 4s. You can still make seating decisions."
    );
  }
}

function resolveProblem(id) {
  const problem = problems.find((p) => p.id === id);
  if (!problem) return;
  if (problem.kind === "wifi") {
    const customer = findCustomer(problem.customerId);
    if (customer && stillInside(customer)) {
      customer.happiness = Math.min(100, customer.happiness + 10);
      customer.boost = "someone helped with the Wi-Fi";
      addFloat(customer, "Wi-Fi fixed · +10 mood");
    }
  }
  queueActionEffect("complete", { at: problemPosition(problem) }, 0.65);
  cafeAudio.play("complete");
  problems = problems.filter((p) => p.id !== id);
  if (
    problem.kind === "spill" &&
    !customers.some((c) => c.table === problem.table && stillInside(c))
  ) {
    dirtyTables = dirtyTables.filter((table) => table !== problem.table);
  }
  // Release the repair task before resuming normal service.
  if (managerTask?.problemId === id) managerTask = null;
  let releasedStaff = false;
  for (const worker of staff) {
    if (worker.assignment?.problemId !== id) continue;
    worker.assignment = null;
    worker.cd = 0;
    worker.task = "Ready";
    releasedStaff = true;
  }
  if (releasedStaff) renderStaff();
  operationsStats.fixed++;
  story.push(`${problem.title}: resolved by ${problem.assigned || "the manager"}.`);
  if (problem.kind === "machine") {
    // Fill free slots immediately; existing brews keep their remaining time
    // and already-consumed ingredients. New brews still require supplies.
    while (startBrew()) {
      /* resume queued drinks */
    }
    const service = coffeeServiceStatus();
    const message =
      service.state === "supplies"
        ? `Machine repaired. ${service.detail}`
        : "Machine repaired. Brewing resumed.";
    document.getElementById("actionFeedback").textContent = message;
    addEvent(message, service.state === "supplies");
  } else if (problem.kind === "spill") {
    const message = `Spill cleaned at T${problem.table + 1}.`;
    document.getElementById("actionFeedback").textContent = message;
    addEvent(message);
    renderBoard();
  } else addEvent(`${problem.title}: sorted.`);
  updateOrderStatus();
  updateCustomerControls();
}

function updateOperations(dt) {
  walkInsHeldFor = Math.max(0, walkInsHeldFor - dt);
  walkInHoldCooldown = Math.max(0, walkInHoldCooldown - dt);
  if (managerTask) {
    if (managerActor.scene?.arrived) managerTask.time -= dt;
    if (managerTask.time <= 0) {
      const task = managerTask;
      managerTask = null;
      if (task.kind === "restock") {
        stock[task.resource] += supplyPacks[task.resource].amount;
        cafeAudio.play("stock");
        addEvent(`${supplyPacks[task.resource].name} restocked.`);
      } else resolveProblem(task.problemId);
    }
  }
  deliveries.forEach((d) => {
    d.time -= dt;
  });
  for (const d of deliveries.filter((d) => d.time <= 0)) {
    stock[d.resource] += supplyPacks[d.resource].amount;
    cafeAudio.play("stock");
    addEvent(`${supplyPacks[d.resource].name} delivery arrived.`);
  }
  deliveries = deliveries.filter((d) => d.time > 0);
  for (const m of staff) {
    if (!m.assignment || m.rest > 0) continue;
    const assignment = m.assignment;
    if (m.scene?.arrived) assignment.time -= dt;
    if (assignment.time <= 0 || !problems.some((p) => p.id === assignment.problemId)) {
      if (assignment.time <= 0) resolveProblem(assignment.problemId);
      m.assignment = null;
      m.energy = Math.max(0, m.energy - 4);
      renderStaff();
    }
  }
  for (const problem of problems) {
    const affected = customers.filter(
      (c) =>
        isSeated(c) &&
        (problem.kind === "wifi"
          ? c.id === problem.customerId
          : problem.kind === "spill" && c.table === problem.table)
    );
    affected.forEach((c) => {
      c.happiness = Math.max(0, c.happiness - dt * 0.6);
      c.cause =
        problem.kind === "spill"
          ? "a spill was left at the table"
          : "they could not connect to Wi-Fi";
    });
  }
  for (const p of problems.filter(
    (p) => p.kind === "wifi" && !customers.some((c) => c.id === p.customerId && stillInside(c))
  )) {
    if (managerTask?.problemId === p.id) managerTask = null;
    problems = problems.filter((x) => x !== p);
  }
  nextProblemIn -= dt;
  if (nextProblemIn <= 0 && timeLeft > 9) {
    createProblem();
    nextProblemIn = (cafe.successfulShifts === 0 ? 24 : 12) + Math.random() * 4;
  }
}

function settleOperations() {
  const cancelled = [...deliveries, ...(managerTask?.kind === "restock" ? [managerTask] : [])];
  const refund = cancelled.reduce((sum, t) => sum + t.cost, 0);
  if (refund) {
    sales += refund;
    operationsStats.restockCost -= refund;
    story.push(`Unfinished supply orders refunded at closing: $${refund}.`);
  }
  managerTask = null;
  deliveries = [];
  staff.forEach((m) => {
    m.assignment = null;
  });
}

function problemMarkup(problem, compact = false) {
  const owner = problem.assigned;
  const action =
    problem.kind === "spill"
      ? "Clean spill"
      : problem.kind === "machine"
        ? "Repair machine"
        : "Fix Wi-Fi";
  return /* HTML */ `<div class="problem-card">
    ${compact ? "" : `<strong>${esc(problem.title)}</strong><p>${esc(problem.detail)}</p>`}
    ${owner
      ? /* HTML */ `<small
          >${owner === "You" ? "You are" : `${esc(owner)} is`}
          ${problem.kind === "spill" ? "cleaning" : "handling it"} ·
          <span id="problem-time-${problem.id}"></span
        ></small>`
      : /* HTML */ `<div class="table-actions">
          <button
            onclick="handleProblem(${problem.id})"
            ${managerTask ? "disabled" : ""}
          >
            ${action} · 4s</button
          ><button
            onclick="handleProblem(${problem.id},true)"
            ${staff.some((m) => m.rest <= 0 && !m.assignment) ? "" : "disabled"}
          >
            Send staff · 7s
          </button>
        </div>`}
  </div>`;
}

function updateProblemPopover() {
  const popover = document.getElementById("problemPopover");
  const problem = running && focus.kind === "problem" && problems.find((p) => p.id === focus.id);
  popover.hidden = !problem;
  if (!problem) {
    popover.innerHTML = "";
    popover.dataset.key = "";
    return;
  }
  const key = JSON.stringify([
    problem.id,
    problem.assigned,
    !!managerTask,
    staff.some((m) => m.rest <= 0 && !m.assignment)
  ]);
  if (popover.dataset.key !== key) {
    popover.dataset.key = key;
    popover.innerHTML =
      /* HTML */ `<div class="problem-popover-heading"><h3 id="problemPopoverTitle">${esc(
        problem.title
      )}</h3><button class="problem-close" onclick="openFocus('none')" aria-label="Close problem options">×</button></div>` +
      problemMarkup(problem, true);
  }
  const position = problemPosition(problem);
  const room = document.getElementById("sceneStage").getBoundingClientRect();
  const rect = canvas.getBoundingClientRect();
  const x = rect.left - room.left + (position.x / sceneSize.width) * rect.width;
  const y = rect.top - room.top + (position.y / sceneSize.height) * rect.height;
  const height = popover.getBoundingClientRect().height;
  popover.style.left = `${Math.max(8, Math.min(x - 140, room.width - 288))}px`;
  popover.style.top = `${Math.max(8, Math.min(y + 22, room.height - height - 8))}px`;
}

function tableAtPoint(point) {
  if (!point?.inside) return null;
  for (let table = 0; table < cafe.tables; table++) {
    const position = tablePositions[table],
      art = tableArtwork(table);
    if (
      Math.abs(point.x - position.x) <= art.width / 2 + 12 &&
      point.y >= position.y - 30 &&
      point.y <= position.y + 90
    )
      return table;
  }
  return null;
}

function problemAtPoint(point) {
  if (!point?.inside) return null;
  return problems.find((p) => {
    const pos = problemPosition(p);
    return Math.hypot(pos.x - point.x, pos.y - point.y) <= 24;
  });
}

function setCounterTab(tab) {
  if (!running || !["supplies", "tray", "special", "orders"].includes(tab)) return;
  counterTab = tab;
  openFocus("machine");
  document.getElementById(`counterTabButton-${tab}`)?.focus?.();
}

function counterOrderMarkup() {
  return (
    tickets
      .map((t) => {
        const c = findCustomer(t.id);
        if (!c) return "";
        return (
          /* HTML */ `<div class="drink-row"><span><b>${esc(c.name)} · T${
            c.table + 1
          }</b><small>${esc(t.drink)}${
            t.special ? " · special" : t.repeat ? " · follow-up" : ""
          } · ${esc(drinkStatus(c))}</small></span>` +
          (t.state === "ready"
            ? /* HTML */ `<button
                onclick="pickupDrink(${c.id})"
                ${managerTask || carriedTickets().length >= trayCapacity ? "disabled" : ""}
              >
                Add to tray
              </button>`
            : "") +
          "</div>"
        );
      })
      .join("") || '<p class="muted">No drink orders yet.</p>'
  );
}

function counterMarkup() {
  const ready = tickets.filter((t) => t.state === "ready").length;
  const tabs = [
    ["supplies", "Supplies"],
    ["tray", `Tray ${carriedTickets().length}/${trayCapacity}`],
    ["special", "Special"],
    ["orders", `Orders ${tickets.length}`]
  ];
  const nav = /* HTML */ `<div
    class="counter-tabs"
    role="group"
    aria-label="Counter sections"
  >
    ${tabs
      .map(
        ([id, label]) =>
          /* HTML */ `<button
            id="counterTabButton-${id}"
            aria-pressed="${counterTab === id}"
            onclick="setCounterTab('${id}')"
          >
            ${label}
          </button>`
      )
      .join("")}
  </div>`;
  let content;
  if (counterTab === "supplies") {
    content = supplyMarkup() + '<p class="counter-note">Restock: your time · Delivery: +$4</p>';
  } else if (counterTab === "tray") {
    const tray = carriedTickets();
    const tables = [
      ...new Set(tray.map((t) => findCustomer(t.id)?.table).filter((t) => t != null))
    ];
    content =
      /* HTML */ `<button class="counter-load" onclick="loadTray()" ${
        managerTask || !ready || tray.length >= trayCapacity ? "disabled" : ""
      }>Load up to 3 ready drinks · ${ready} ready</button>` +
      (tray.length
        ? /* HTML */ `<div class="tray-contents">
              ${tray
                .map((t) => {
                  const c = findCustomer(t.id);
                  return `<p>${esc(c?.name || "Guest")} · ${esc(t.drink)} · T${
                    (c?.table ?? 0) + 1
                  }</p>`;
                })
                .join("")}
            </div>
            <div class="table-actions">
              ${tables
                .map(
                  (table) =>
                    /* HTML */ `<button
                      onclick="deliverTrayToTable(${table})"
                      ${managerTask ? "disabled" : ""}
                    >
                      Serve T${table + 1}
                    </button>`
                )
                .join("")}
            </div>`
        : '<p class="muted">Your tray is empty.</p>');
  } else if (counterTab === "special") {
    content =
      dailySpecial && dailySpecial.kind !== "none"
        ? /* HTML */ `<div class="counter-special">
            <img
              class="live-special-art"
              src="assets/ui-${dailySpecial.kind === "quick" ? "quick" : "pastry"}-painted.png"
              alt=""
            /><strong
              >${dailySpecial.kind === "quick" ? "Express espresso" : "Coffee + pastry"} ·
              $${dailySpecial.price}</strong
            ><small
              >${dailySpecial.remaining} left · ${dailySpecial.sold}
              served${dailySpecial.active ? "" : " · paused"}</small
            ><button
              onclick="stopSpecial()"
              ${dailySpecial.active ? "" : "disabled"}
            >
              Pause promotion
            </button>
          </div>`
        : '<div class="counter-special"><img class="live-special-art" src="assets/ui-cup-painted.png" alt=""><strong>House menu</strong><small>Choose a special before opening.</small></div>';
  } else content = counterOrderMarkup();
  const fault = problems.find((p) => p.kind === "machine");
  return (
    nav +
    (fault
      ? `<button class="counter-fault" onclick="openFocus('problem',${fault.id})">! Machine needs attention</button>`
      : "") +
    `<section class="counter-tab-content" aria-label="${counterTab}">${content}</section>`
  );
}

function renderOperations() {
  const shortages = Object.keys(stock).filter((key) => stock[key] < 3);
  const label = `Counter · ${
    shortages.length
      ? shortages.map((k) => `${supplyPacks[k].name} ${stock[k]}`).join(" / ")
      : `${stock.cups} cups · ${stock.milk} milk`
  } · Tray ${carriedTickets().length}/${trayCapacity}`;
  const status = document.getElementById("counterStatus");
  const service = coffeeServiceStatus();
  const counterLabel =
    service.state === "ready"
      ? label
      : `${service.label} · Tray ${carriedTickets().length}/${trayCapacity}`;
  status.dataset.service = service.state;
  status.title = service.detail;
  status.setAttribute("aria-label", counterLabel);
  const statusKey = `${stock.cups}:${stock.milk}:${stock.pastries}:${carriedTickets().length}:${
    service.state
  }`;
  if (status.dataset.key !== statusKey) {
    status.dataset.key = statusKey;
    status.innerHTML = /* HTML */ `<img
        src="assets/ui-cups-painted.png"
        alt=""
      /><span>${stock.cups}<small> cups</small></span
      ><img
        src="assets/ui-milk-painted.png"
        alt=""
      /><span>${stock.milk}<small> milk</small></span
      ><span class="tray-count">☕ ${carriedTickets().length}/${trayCapacity}</span
      >${service.state !== "ready" ? '<b class="counter-alert">!</b>' : ""}`;
  }
  const work = document.getElementById("managerWork");
  work.hidden = !managerTask;
  if (managerTask) {
    const label =
      managerTask.kind === "restock"
        ? `Restocking ${supplyPacks[managerTask.resource].name.toLowerCase()}`
        : problems.find((p) => p.id === managerTask.problemId)?.kind === "spill"
          ? "Cleaning spill"
          : "Handling a café problem";
    document.getElementById("managerTaskName").textContent = `${
      managerActor.scene?.moving ? "Walking · " : ""
    }${label} · ${Math.max(0, Math.ceil(managerTask.time))}s`;
    document.getElementById("managerTaskProgress").value =
      100 * (1 - managerTask.time / managerTask.total);
  }
  const issueMarkup =
    problems
      .map(
        (p) =>
          /* HTML */ `<button
            class="attention-item blocked"
            onclick="openFocus('problem',${p.id})"
          >
            <strong>${esc(p.title)}</strong
            ><small>${p.assigned ? `${esc(p.assigned)} is handling it` : "Needs help"}</small>
          </button>`
      )
      .join("") || '<p class="empty muted">No spills or equipment problems.</p>';
  const list = document.getElementById("problemList");
  if (list.dataset.key !== issueMarkup) {
    list.dataset.key = issueMarkup;
    list.innerHTML = issueMarkup;
  }
  const pending = [...deliveries, ...(managerTask?.kind === "restock" ? [managerTask] : [])];
  for (const task of pending) {
    const timer = document.getElementById(`delivery-${task.resource}`);
    if (timer)
      timer.textContent = `${Math.max(0, Math.ceil(task.time))}s until +${
        supplyPacks[task.resource].amount
      }`;
  }
  for (const p of problems) {
    const task = problemTask(p);
    const timer = document.getElementById(`problem-time-${p.id}`);
    if (timer && task)
      timer.textContent = `${problemWorkPaused(p) ? "Paused · " : ""}${Math.max(
        0,
        Math.ceil(task.time)
      )}s left`;
  }
}

function problemTask(problem) {
  return managerTask?.problemId === problem.id
    ? managerTask
    : staff.find((worker) => worker.assignment?.problemId === problem.id)?.assignment || null;
}

function problemWorkPaused(problem) {
  return (
    paused ||
    !!guestDrag?.active ||
    staff.some((worker) => worker.assignment?.problemId === problem.id && worker.rest > 0)
  );
}

function drawProblems(context) {
  for (const problem of problems) {
    const position = problemPosition(problem);
    const task = problemTask(problem);
    if (problem.kind === "spill") {
      context.save();
      const progress = task ? Math.max(0, Math.min(1, 1 - task.time / task.total)) : 0;
      const remaining = Math.sqrt(1 - progress);
      context.globalAlpha = 0.55 * remaining;
      context.fillStyle = "#805435";
      context.beginPath();
      context.ellipse(position.x, position.y, 22 * remaining, 10 * remaining, -0.2, 0, Math.PI * 2);
      context.fill();
      for (const [dx, dy, r] of [
        [-23, 2, 3],
        [19, -8, 2.5],
        [10, 12, 2]
      ]) {
        context.beginPath();
        context.ellipse(
          position.x + dx,
          position.y + dy,
          r * remaining,
          r * 0.55 * remaining,
          0,
          0,
          Math.PI * 2
        );
        context.fill();
      }
      context.restore();
    }
    context.save();
    drawCircle(position.x, position.y, 14, task ? "#fffaf0" : "#f0d6c6", context);
    if (task) {
      const progress = Math.max(0, Math.min(1, 1 - task.time / Math.max(1, task.total)));
      context.lineWidth = 4;
      context.strokeStyle = "#fffaf0";
      context.beginPath();
      context.arc(position.x, position.y, 18, 0, Math.PI * 2);
      context.stroke();
      context.lineWidth = 3;
      context.strokeStyle = "#d6d9c6";
      context.stroke();
      context.strokeStyle = "#59633d";
      context.beginPath();
      context.arc(position.x, position.y, 18, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
      context.stroke();
    }
    context.textAlign = "center";
    context.font = task ? "600 12px sans-serif" : "bold 15px sans-serif";
    context.fillStyle = task ? "#59633d" : "#98573c";
    context.fillText(
      task ? (problemWorkPaused(problem) ? "Ⅱ" : String(Math.max(0, Math.ceil(task.time)))) : "!",
      position.x,
      position.y + 5
    );
    context.restore();
    if (problem.kind === "spill" && task && task.time < task.total) {
      const pose = actionPose("clean", 1 - task.time / task.total);
      drawCloth(context, position.x + pose.stroke * 14, position.y + 11, pose.stroke * 0.08);
    }
  }
}

// REQUESTS INBOX & RESERVATION BOARD

// small decisions with knock-on effects. Each one touches a system
// that already exists (music, staff energy, tables, the room's mix of people),
// so the consequences surface through the neighbour effects and reputation.

let requests = [];
let reservations = [];
let liveAct = null; // a busker currently playing
let requestSeq = 0;
let nextRequestIn = 6;
const requestTtl = 12;
const holdWindow = 12; // seconds before arrival that a booked table is held
const arrivalWait = 8; // how long a guest waits at the door for their table

const pickOne = (list) => list[Math.floor(Math.random() * list.length)];
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]
  );
const elapsed = () => 60 - timeLeft;
const stillInside = (c) => !["leaving", "gone"].includes(c.state);
const isSeated = (c) => ["waiting", "drinking"].includes(c.state);
const activeBookings = () => reservations.filter((r) => ["booked", "blocked"].includes(r.state));
const heldTables = () =>
  activeBookings()
    .filter((r) => r.at - elapsed() <= holdWindow)
    .map((r) => r.table);
const tableOpen = (t) =>
  !problems.some((p) => p.kind === "spill" && p.table === t) &&
  !dirtyTables.includes(t) &&
  !customers.some((c) => c.table === t && stillInside(c));

function weightedType() {
  const bag = ["student", "social", "regular"];
  for (const t of Object.keys(cafe.rep)) {
    for (let i = 0; i < Math.round(cafe.rep[t]); i++) bag.push(t);
  }
  return pickOne(bag);
}

const requestKinds = {
  reservation: {
    make() {
      if (elapsed() > 30 || cafe.tables < 2) return null;
      if (activeBookings().length + requests.filter((r) => r.kind === "reservation").length >= 2)
        return null;
      const taken = [
        ...activeBookings().map((r) => r.table),
        ...requests.filter((r) => r.kind === "reservation").map((r) => r.data.table)
      ];
      const open = [...Array(cafe.tables).keys()].filter((t) => !taken.includes(t));
      if (!open.length) return null;
      const table = pickOne(open);
      const type = weightedType();
      const who = pickIdentity(type);
      const at = Math.round(elapsed() + 18 + Math.random() * 8);
      const size = Math.min(pickOne([1, 2, 3, 4]), tableArtwork(table).chairs.length);
      return {
        title: `${who.name} would like to book Table ${table + 1}`,
        text: `${size} ${type} guest${size > 1 ? "s" : ""}, arriving when the timer reads ${
          60 - at
        }s. The table is held for them from ${60 - at + holdWindow}s.`,
        yes: "Book it",
        no: "Decline",
        data: { table, type, who, at, size }
      };
    },
    accept(req) {
      const { table, type, who, at, size } = req.data;
      reservations.push({
        id: req.id,
        table,
        type,
        who,
        at,
        size,
        state: "booked",
        wait: arrivalWait,
        held: false
      });
      story.push(`You booked Table ${table + 1} for ${who.name}.`);
      addEvent(`Booked Table ${table + 1} for ${who.name}.`);
    },
    decline(req, expired) {
      const { who } = req.data;
      story.push(
        expired
          ? `You never answered ${who.name}'s booking request.`
          : `You turned down ${who.name}'s booking.`
      );
      addEvent(`${who.name}'s booking request was ${expired ? "left unanswered" : "declined"}.`);
    }
  },

  music: {
    make() {
      const c = customers.find(
        (x) =>
          isSeated(x) &&
          !x.askedMusic &&
          ((x.type === "social" && cafe.music < 9) || (x.type === "regular" && cafe.music > 1))
      );
      if (!c) return null;
      c.askedMusic = true;
      const dir = c.type === "social" ? 2 : -2;
      return {
        title: `${c.name} asks about the music`,
        text:
          dir > 0
            ? "Could it be a bit louder? It would suit the mood. (Others may not enjoy it.)"
            : "Could it be a bit quieter? It's hard to chat. (The lively crowd may drift off.)",
        yes: dir > 0 ? "Turn it up" : "Turn it down",
        no: "Leave it",
        data: { ref: c.id, dir }
      };
    },
    accept(req) {
      const { ref, dir } = req.data;
      cafe.music = Math.max(0, Math.min(10, cafe.music + dir));
      document.getElementById("liveMusic").value = cafe.music;
      document.getElementById("liveMusicValue").textContent = cafe.music;
      saveGame();
      const c = findCustomer(ref);
      if (c && stillInside(c)) {
        c.happiness = Math.min(100, c.happiness + 8);
        c.boost = "the owner listened to their music request";
      }
      story.push(`You turned the music ${dir > 0 ? "up" : "down"} for ${c ? c.name : "a guest"}.`);
      addEvent(`Music ${dir > 0 ? "up" : "down"} to ${cafe.music}.`);
    },
    decline(req) {
      const c = findCustomer(req.data.ref);
      if (c && stillInside(c)) {
        c.happiness = Math.max(0, c.happiness - 8);
        c.cause = `${c.name}'s music request was waved off`;
        story.push(`You left the music alone and ${c.name} noticed.`);
      }
      addEvent("You left the music as it was.");
    }
  },

  live: {
    make() {
      if (liveAct || elapsed() > 38) return null;
      const name = pickOne(["Odile", "Marcus", "Lucía"]);
      return {
        title: `${name}, a busker, offers to play`,
        text: "Twenty seconds of guitar for tips. The lively crowd will love it. It adds noise, and studying won't be easy.",
        yes: "Let them play",
        no: "Not today",
        data: { name }
      };
    },
    accept(req) {
      liveAct = { name: req.data.name, t: 20 };
      story.push(`${liveAct.name} started playing live music.`);
      addEvent(`${liveAct.name} starts playing.`);
    },
    decline(req) {
      addEvent(`${req.data.name} wandered off with their guitar.`);
    }
  },

  break: {
    make() {
      const idx = staff.findIndex(
        (m) => m.energy < 60 && !m.rest && !m.askedBreak && !m.assignment
      );
      if (idx < 0) return null;
      staff[idx].askedBreak = true;
      const m = staff[idx];
      return {
        title: `${m.name} is running low`,
        text: "A 10-second break recovers up to 40 energy. They will be off service while resting; pushing on increases the risk of mistakes.",
        yes: "Take a break",
        no: "Not now",
        data: { idx }
      };
    },
    accept(req) {
      restStaff(req.data.idx);
    },
    decline(req, expired) {
      const m = staff[req.data.idx];
      if (!m || m.rest > 0) return;
      m.grumpy = true;
      story.push(
        `${m.name} was ${
          expired ? "left waiting" : "told to push on"
        } and got grumpy. Orders started slipping.`
      );
      addEvent(`${m.name} looks unimpressed.`, true);
      renderStaff();
    }
  }
};

function updateRequests(dt) {
  requests.forEach((r) => {
    r.ttl -= dt;
  });
  requests.filter((r) => r.ttl <= 0).forEach((r) => resolveRequest(r.id, false, true));

  nextRequestIn -= dt;
  if (nextRequestIn <= 0 && requests.length < 3 && timeLeft > 8) {
    const kinds = Object.keys(requestKinds);
    const order =
      requestSeq === 0
        ? ["reservation", ...kinds.filter((k) => k !== "reservation")]
        : kinds.sort(() => Math.random() - 0.5);
    for (const kind of order) {
      const made = requestKinds[kind].make();
      if (!made) continue;
      requests.push({ id: ++requestSeq, kind, ttl: requestTtl, ...made });
      addEvent(`New request: ${made.title}`);
      renderInbox();
      break;
    }
    nextRequestIn = 9 + Math.random() * 6;
  }
  tickDesk();
}

function resolveRequest(id, accepted, expired = false) {
  const req = requests.find((r) => r.id === id);
  if (!req || !running) return;
  requests = requests.filter((r) => r !== req);
  requestKinds[req.kind][accepted ? "accept" : "decline"](req, expired);
  if (accepted) effects.requestsAccepted++;
  else effects.requestsDeclined++;
  document.getElementById("actionFeedback").textContent =
    document.getElementById("gameMessage").textContent;
  renderInbox();
  renderBoard();
  if (focus.kind === "request" && focus.id === id) openFocus("none");
  updateCustomerControls();
}

function updateReservations(dt) {
  reservations.forEach((r) => {
    if (r.state === "booked") {
      if (!r.held && r.at - elapsed() <= holdWindow) {
        r.held = true;
        addEvent(`Table ${r.table + 1} is now held for ${r.who.name}.`);
        renderBoard();
      }
      if (elapsed() >= r.at) {
        if (tableOpen(r.table)) {
          seatReservation(r, false);
        } else {
          r.state = "blocked";
          r.wait = arrivalWait;
          addEvent(`${r.who.name} is at the door and Table ${r.table + 1} isn't ready.`, true);
          renderBoard();
        }
      }
    } else if (r.state === "blocked") {
      if (tableOpen(r.table)) {
        seatReservation(r, true);
      } else {
        r.wait -= dt;
        if (r.wait <= 0) missReservation(r);
      }
    }
  });
}

function seatReservation(r, late) {
  r.state = "seated";
  effects.reservationsKept++;
  visitors += r.size || 1;
  arrivals[r.type] += r.size || 1;
  seatParty(r.type, r.who, r.table, r.size || 1, {
    reserved: true,
    patience: customerTypes[r.type].patience + 4,
    happiness: late ? 70 : 85
  });
  story.push(
    late
      ? `${r.who.name} waited at the door, then got their table.`
      : `${r.who.name} arrived to a table that was ready.`
  );
  addEvent(`${r.who.name} arrives for Table ${r.table + 1}.`);
  renderBoard();
}

function missReservation(r) {
  r.state = "missed";
  outcomes.turnedAway += r.size || 1;
  effects.reservationsMissed++;
  const n = r.table + 1;
  const why = dirtyTables.includes(r.table)
    ? `Table ${n} was never cleaned`
    : `someone was still at Table ${n}`;
  cafe.rep[r.type] = Math.max(0, cafe.rep[r.type] - 0.8);
  story.push(`${r.who.name}'s booking fell through because ${why}.`);
  addEvent(`${r.who.name} gave up waiting and left.`, true);
  renderBoard();
}

function updateLiveAct(dt) {
  if (!liveAct) return;
  liveAct.t -= dt;
  customers
    .filter((c) => isSeated(c) && c.type === "social")
    .forEach((c) => {
      c.happiness = Math.min(100, c.happiness + dt);
      c.boost = c.boost || "the live music";
    });
  if (liveAct.t > 0) return;
  const fans = customers.filter((c) => isSeated(c) && c.type === "social").length;
  const tip = 2 + 2 * fans;
  sales += tip;
  story.push(
    `${liveAct.name}'s set drew ${fans} social guest${fans === 1 ? "" : "s"}. Tips: $${tip}.`
  );
  addEvent(`${liveAct.name} finishes. Tips: +$${tip}`);
  liveAct = null;
  renderBoard();
}

function reservationText(r) {
  if (r.state === "booked")
    return `arrives in ${Math.max(0, Math.ceil(r.at - elapsed()))}s${
      r.held ? " · table held" : ""
    }`;
  if (r.state === "blocked")
    return `waiting at the door · ${Math.max(0, Math.ceil(r.wait))}s. Clear the table!`;
  return r.state === "seated" ? "seated" : "gave up waiting";
}

function renderInbox() {
  updateBoardView();
  document.getElementById("inboxCount").textContent = requests.length || "";
  document.getElementById("inboxList").innerHTML =
    requests
      .map(
        (r) =>
          /* HTML */ `<button
            class="attention-item"
            onclick="openFocus('request', ${r.id})"
          >
            <strong>${esc(r.title)}</strong
            ><progress
              id="rq-t-${r.id}"
              max="${requestTtl}"
              value="${r.ttl}"
              aria-label="Time to answer"
            ></progress>
          </button>`
      )
      .join("") || '<p class="muted empty">No requests</p>';
}

function renderBoard() {
  updateBoardView();
  const rows = activeBookings().map(
    (r) =>
      /* HTML */ `<button
        class="attention-item ${r.state}"
        onclick="openFocus('booking', ${r.id})"
      >
        <strong>🔖 ${r.size || 1} guests · T${r.table + 1}</strong
        ><small id="rv-${r.id}">${esc(reservationText(r))}</small>
      </button>`
  );
  if (liveAct)
    rows.push(
      /* HTML */ `<button
        class="attention-item"
        onclick="openFocus('live')"
      >
        <strong>🎸 ${esc(liveAct.name)}</strong
        ><small id="live-left">${Math.ceil(liveAct.t)}s left</small>
      </button>`
    );
  document.getElementById("boardList").innerHTML =
    rows.join("") || '<p class="muted empty">No active bookings</p>';
}

// Cheap per-frame updates that never rebuild the buttons under the player's cursor.
function tickDesk() {
  requests.forEach((r) => {
    const bar = document.getElementById(`rq-t-${r.id}`);
    if (bar) bar.value = Math.max(0, r.ttl);
  });
  reservations.forEach((r) => {
    const el = document.getElementById(`rv-${r.id}`);
    const text = reservationText(r);
    if (el && el.textContent !== text) el.textContent = text;
  });
  if (focus.kind === "booking") {
    const booking = reservations.find((r) => r.id === focus.id);
    if (booking) document.getElementById("serviceHelp").textContent = reservationText(booking);
  }
  const live = document.getElementById("live-left");
  if (live && liveAct) live.textContent = `${Math.max(0, Math.ceil(liveAct.t))}s left`;
}

document.getElementById("inboxList").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-req]");
  if (button) resolveRequest(Number(button.dataset.req), button.dataset.answer === "yes");
});

// --------------------
// DAY PHASES, NEIGHBOURHOOD TRENDS & REVIEWS
// --------------------
// The day moves through three phases that reshape who walks in. A trend, known
// from the morning brief, pushes the whole neighbourhood in one direction.
// Customers then write reviews built from what actually happened to them, and
// the resulting rating nudges how busy the café is tomorrow.

const trends = [
  {
    id: "ordinary",
    title: "An ordinary day",
    weight: 2,
    bias: {},
    rate: 1,
    noise: 0,
    stay: 0,
    drinks: [],
    blurb: "Nothing special is happening nearby."
  },
  {
    id: "exams",
    title: "Exam week",
    weight: 2,
    bias: { student: 5 },
    rate: 1,
    noise: 0,
    stay: 3,
    drinks: ["espresso", "espresso"],
    blurb: "Students are flooding in, and they stay a while. Wi-Fi and quiet matter today."
  },
  {
    id: "festival",
    title: "Street festival",
    weight: 2,
    bias: { social: 5 },
    rate: 0.8,
    noise: 2,
    stay: 0,
    drinks: ["latte", "latte"],
    blurb: "Crowds and noise spill in from outside. Expect a lively room."
  },
  {
    id: "market",
    title: "Market morning",
    weight: 2,
    bias: { regular: 5 },
    rate: 0.95,
    noise: 0,
    stay: 0,
    drinks: [],
    blurb: "Neighbours stop by on their way home. Regulars are out in force."
  },
  {
    id: "cold",
    title: "Cold snap",
    weight: 2,
    bias: {},
    rate: 1,
    noise: 0,
    stay: 2,
    drinks: ["latte", "latte", "tea", "tea"],
    blurb: "Everyone wants something warm. Lattes and tea lead, and the machine will be busy."
  },
  {
    id: "rain",
    title: "Rainy day",
    weight: 1,
    bias: { student: 2, regular: 2 },
    rate: 1.25,
    noise: -1,
    stay: 4,
    drinks: ["tea"],
    blurb: "Fewer people come out, but those who do stay and stay."
  }
];

function getTrend() {
  if (cafe.successfulShifts === 0 && cafe.trend?.id !== "ordinary")
    cafe.trend = { day: cafe.day, id: "ordinary" };
  if (!cafe.trend || cafe.trend.day !== cafe.day) {
    const previous = cafe.trend && cafe.trend.id;
    const id =
      cafe.successfulShifts === 0
        ? "ordinary" // learn ordinary service before weather and specialist goals
        : pickOne(
            trends.filter((t) => t.id !== previous).flatMap((t) => Array(t.weight).fill(t.id))
          );
    cafe.trend = { day: cafe.day, id };
    saveGame();
  }
  return trends.find((t) => t.id === cafe.trend.id) || trends[0];
}

const phases = [
  {
    name: "Morning",
    from: 0,
    rate: 1.2,
    bias: { student: 2, regular: 2 },
    tint: "rgba(255, 214, 140, 0.10)",
    line: "Morning: a gentle start. Students and regulars drift in."
  },
  {
    name: "Lunch rush",
    from: 20,
    rate: 0.8,
    bias: { social: 3 },
    tint: "rgba(255, 255, 255, 0)",
    line: "Lunch rush: the room is filling up fast."
  },
  {
    name: "Evening",
    from: 42,
    rate: 1,
    bias: { student: 3, regular: 1 },
    tint: "rgba(110, 80, 150, 0.14)",
    line: "Evening: things slow down and people settle in."
  }
];
let phaseIndex = -1;

function currentPhase() {
  const t = elapsed();
  let phase = phases[0];
  for (const p of phases) if (t >= p.from) phase = p;
  return phase;
}

function updatePhase(announce = true) {
  const phase = currentPhase();
  const index = phases.indexOf(phase);
  if (index === phaseIndex) return;
  phaseIndex = index;
  document.getElementById("phaseName").textContent = phase.name;
  document.getElementById("trendName").textContent = getTrend().title;
  document.getElementById("phaseLine").title = `${phase.name} · ${getTrend().title}`;
  if (announce) addEvent(phase.line);
}

function pushBias(choices) {
  for (const source of [getTrend().bias, currentPhase().bias]) {
    for (const [type, count] of Object.entries(source)) {
      for (let i = 0; i < count; i++) choices.push(type);
    }
  }
}

// A good rating brings a few more people through the door; a poor one, fewer.
const ratingRate = () => 1 - Math.max(-0.12, Math.min(0.12, (cafe.rating - 3) * 0.06));
const starString = (n) => "★".repeat(n) + "☆".repeat(5 - n);

// ---- Reviews ----

let reviews = [];

function recordReview(c, outcome) {
  let stars = Math.max(1, Math.min(5, Math.round(c.happiness / 20)));
  if (outcome === "unserved") stars = Math.min(stars, 2);
  reviews.push({
    name: c.name,
    type: c.type,
    drink: c.drink,
    stars,
    outcome,
    cause: c.cause || (outcome === "unserved" ? "they waited too long" : ""),
    boost: c.boost || "",
    loud: !!c.complaintMade,
    wifi: cafe.wifi > 0,
    reserved: !!c.reserved,
    longWait: (c.waited || 0) > c.patience * 0.7
  });
}

const reviewOpeners = {
  5: ["A real find.", "Instantly my new spot.", "Warm, calm, lovely."],
  4: ["Really nice little café.", "Would happily come back.", "Good vibes."],
  3: ["Decent, with a catch.", "Fine. Not perfect.", "Mixed feelings."],
  2: ["Not the best visit.", "Wanted to like it.", "A rough one."],
  1: ["Sadly, no.", "Would not repeat.", "Disappointing."]
};

function writeReview(r) {
  const bits = [];
  if (r.outcome === "unserved") bits.push("I never even got my drink.");
  if (r.stars <= 3 && r.cause) bits.push(`Lost a star because ${r.cause}.`);
  if (r.stars >= 3 && r.boost) bits.push(`The highlight: ${r.boost}.`);
  if (r.loud && r.stars <= 3) bits.push("Far too loud for me.");
  if (r.type === "student" && r.wifi && r.stars >= 3) bits.push("The Wi-Fi was a lifesaver.");
  if (r.reserved)
    bits.push(r.stars >= 4 ? "They had our table ready." : "Even with a booking it wasn't smooth.");
  if (r.longWait && r.stars >= 3) bits.push("A bit of a wait, though.");
  if (r.outcome !== "unserved") {
    if (r.stars >= 4) bits.push(`The ${r.drink} was ${pickOne(["spot on", "just right"])}.`);
    else if (r.stars <= 2) bits.push(`The ${r.drink} was meh.`);
  }
  return [pickOne(reviewOpeners[r.stars]), ...bits.slice(0, 2)].join(" ");
}

function renderReviews() {
  const box = document.getElementById("resultReviews");
  const line = document.getElementById("resultRating");
  if (!reviews.length) {
    line.textContent = `No reviews today · neighbourhood rating ★ ${cafe.rating.toFixed(1)}`;
    box.innerHTML = "";
    return;
  }
  const average = reviews.reduce((sum, r) => sum + r.stars, 0) / reviews.length;
  line.textContent =
    `Today ★ ${average.toFixed(1)} from ${reviews.length} visit${
      reviews.length === 1 ? "" : "s"
    } · ` + `neighbourhood rating ★ ${cafe.rating.toFixed(1)}`;

  const sorted = [...reviews].sort((a, b) => a.stars - b.stars);
  const chosen = new Set([sorted[0], sorted[sorted.length - 1]]);
  const rest = reviews.filter((r) => !chosen.has(r)).sort(() => Math.random() - 0.5);
  while (chosen.size < Math.min(4, reviews.length) && rest.length) chosen.add(rest.pop());

  box.innerHTML = [...chosen]
    .sort((a, b) => b.stars - a.stars)
    .map(
      (r) =>
        `<div class="review"><div class="stars" aria-label="${r.stars} out of 5 stars">${starString(
          r.stars
        )}</div>` +
        `<p>“${esc(writeReview(r))}”</p><small>${esc(r.name)}, ${esc(r.type)}</small></div>`
    )
    .join("");
}

// --------------------
// CUSTOMER OUTCOMES
// --------------------

function adjustRep(customer, amount, fallback) {
  const r = cafe.rep;
  r[customer.type] = Math.max(0, Math.min(6, r[customer.type] + amount));
  story.push(
    amount > 0
      ? `${customer.name} (${customer.type}) left happy${
          customer.boost ? " because " + customer.boost : ""
        }.`
      : `${customer.name} (${customer.type}) left unhappy because ${customer.cause || fallback}.`
  );
}

function recordOutcome(customer, outcome) {
  if (customer.outcomeRecorded) return;

  customer.outcomeRecorded = true;
  outcomes[outcome]++;
  if (outcome === "happy") missionStats[customer.type].happy++;

  // Only customers who actually sat down contribute reviews
  satisfactionTotal += Math.max(0, Math.min(100, customer.happiness));
  completedVisits++;
  recordReview(customer, outcome);
  recordEmergenceOutcome(customer, outcome);
}

function leaveCustomer(customer) {
  if (["leaving", "gone"].includes(customer.state)) return;

  const wasServed = customer.state === "drinking";

  if (wasServed) {
    const outcome = customer.happiness >= 60 ? "happy" : "unhappy";

    recordOutcome(customer, outcome);
    adjustRep(customer, outcome === "happy" ? 0.5 : -0.3, "the visit fell flat");

    addEvent(
      outcome === "happy"
        ? `A satisfied ${customer.type} finished and left. ♥`
        : `A ${customer.type} finished but was unhappy.`,
      outcome === "unhappy"
    );
  } else {
    recordOutcome(customer, "unserved");
    adjustRep(customer, -0.3, "they waited too long");
    addEvent(`A ${customer.type} left without being served.`, true);
  }

  if (customer.reserved) {
    if (wasServed && customer.happiness >= 60) {
      cafe.rep[customer.type] = Math.min(6, cafe.rep[customer.type] + 0.5);
      sales += 3;
      story.push(`${customer.name}'s reservation paid off. They left a $3 tip.`);
    } else {
      cafe.rep[customer.type] = Math.max(0, cafe.rep[customer.type] - 0.5);
      story.push(`${customer.name} booked a table and left disappointed. Word gets around.`);
    }
  }

  const reg = cafe.regulars[customer.name];
  if (reg && customer.type === "regular") {
    reg.visits++;
    reg.mood += wasServed && customer.happiness >= 60 ? 1 : -1;
    if (reg.mood < -1) story.push(`${customer.name} may not come back.`);
  }

  cancelOrder(customer.id);

  customer.state = "leaving";
  customer.timer = 0;

  if (
    !customers.some((c) => c.table === customer.table && stillInside(c)) &&
    !dirtyTables.includes(customer.table)
  ) {
    dirtyTables.push(customer.table);
  }

  if (selectedCustomer === customer.id) {
    const next =
      customers.find((guest) => guest.partyId === customer.partyId && guest.state === "waiting") ||
      customers.find((guest) => guest.partyId === customer.partyId && isSeated(guest));
    selectedCustomer = next?.id ?? null;
    if (next && focus.kind === "customer") focus = { kind: "customer", id: next.id };
    if (!next) document.getElementById("selectedCustomer").textContent = "None";
  }
  renderWaiting();
  updateCustomerControls();
}

// CUSTOMER BEHAVIOR

function addLink(a, b, kind, text) {
  links.push({ a, b, kind });
  const key = kind + [a.id, b.id].sort().join("-");
  if (!seenLinks.has(key)) {
    seenLinks.add(key);
    story.push(text);
    addEvent(text, kind === "annoy");
  }
}

// One pure rule serves both the live simulation and the seating forecast.
function neighbourEffect(a, b) {
  if (a.partyId != null && a.partyId === b.partyId) return null;
  if (Math.hypot(a.x - b.x, a.y - b.y) > 270) return null;
  const loudA = a.type === "social" && !(a.quietFor > 0) && a.table !== quietTable;
  const loudB = b.type === "social" && !(b.quietFor > 0) && b.table !== quietTable;
  const damp = Math.max(0.3, 1 - cafe.sound * 0.2);
  if ((loudA && b.type === "student") || (loudB && a.type === "student")) {
    const loud = loudA ? a : b,
      quiet = loudA ? b : a;
    const distraction = -2.5 * damp * (quiet.table === quietTable ? 0.35 : 1);
    return {
      kind: "annoy",
      aRate: loudA ? 0.8 * damp : distraction,
      bRate: loudA ? distraction : 0.8 * damp,
      loud,
      quiet,
      text: `${quiet.name} is distracted by ${loud.name}'s table.`
    };
  }
  if ((loudA && loudB) || (a.type === "regular" && b.type === "regular")) {
    const rate = 0.8 * (loudA && loudB ? damp : 1);
    return {
      kind: "buzz",
      aRate: rate,
      bRate: rate,
      boost: "good company was nearby",
      text: `${a.name} and ${b.name} are hitting it off${
        loudA && loudB && cafe.sound > 0 ? " (panels soften their buzz)" : ""
      }.`
    };
  }
  if (a.type === "student" && b.type === "student") {
    return {
      kind: "buzz",
      aRate: 0.4,
      bRate: 0.4,
      boost: "the quiet suited studying",
      text: `${a.name} and ${b.name} are studying side by side.`
    };
  }
  return null;
}

function neighbourLinks(guests = customers.filter(isSeated)) {
  const result = [];
  for (let i = 0; i < guests.length; i++) {
    for (let j = i + 1; j < guests.length; j++) {
      const a = guests[i],
        b = guests[j],
        effect = neighbourEffect(a, b);
      if (effect) result.push({ a, b, ...effect });
    }
  }
  return result;
}

function roomNoiseParts(guests = customers.filter(stillInside)) {
  const conversations = new Map();
  for (const guest of guests) {
    if (guest.type !== "social" || guest.quietFor > 0 || guest.table === quietTable) continue;
    const key = guest.partyId ?? guest.table ?? guest.id;
    conversations.set(key, (conversations.get(key) || 0) + 1);
  }
  const parts = {
    music: cafe.music,
    conversation: [...conversations.values()].reduce((sum, size) => sum + Math.min(4, size + 1), 0),
    crowd: Math.ceil(Math.max(0, guests.length - 3) / 2),
    live: liveAct ? 3 : 0,
    neighbourhood: getTrend().noise,
    panels: -cafe.sound * 2
  };
  return {
    ...parts,
    total: Math.max(
      0,
      Object.values(parts).reduce((sum, value) => sum + value, 0)
    )
  };
}

function roomNoise(guests = customers.filter(stillInside)) {
  return roomNoiseParts(guests).total;
}

function noiseAtTable(table, level = roomNoise()) {
  return Math.max(0, level - (table === quietTable ? 4 : 0));
}

function askPartyQuiet(id) {
  const guest = findCustomer(id);
  if (
    !running ||
    !guest ||
    !isSeated(guest) ||
    guest.type !== "social" ||
    guest.quietFor > 0 ||
    guest.table === quietTable
  )
    return false;
  const before = neighbourLinks();
  partyOf(guest).forEach((member) => {
    member.quietFor = 12;
    member.happiness = Math.max(0, member.happiness - 5);
    addFloat(member, "🤫 12s · −5");
  });
  noteNeighbourRelief(
    before,
    `Asking ${guest.name}'s party for quiet`,
    `you asked ${guest.name}'s party for quiet`
  );
  effects.interventions++;
  managerFeedback(`T${guest.table + 1} will keep quiet for 12s. Party mood −5 each.`);
  return true;
}

function setQuietTable(value) {
  if (!running) return;
  const next = value === "" || value === null ? null : Number(value);
  if (next !== null && (!Number.isInteger(next) || next < 0 || next >= cafe.tables)) return;
  if (next === quietTable) return;
  const before = neighbourLinks();
  quietTable = next;
  if (next !== null)
    noteNeighbourRelief(
      before,
      `Making T${next + 1} a quiet table`,
      `you made T${next + 1} a quiet table`
    );
  effects.interventions++;
  managerFeedback(
    next === null
      ? "Quiet table removed. All tables are open for conversation."
      : `T${
          next + 1
        } is the quiet table: less noise and distraction, but social guests lose buzz and mood.`
  );
}

function toggleWalkIns() {
  if (!running) return;
  if (walkInsHeldFor > 0) {
    walkInsHeldFor = 0;
    managerFeedback("Walk-ins resumed. Waiting guests and bookings kept their places.");
  } else if (walkInHoldCooldown <= 0) {
    walkInsHeldFor = 12;
    walkInHoldCooldown = 30;
    effects.interventions++;
    managerFeedback(
      "New walk-ins paused for 12s. Existing waiting parties and bookings continue; fewer arrivals mean fewer possible sales."
    );
  }
}

function renderNoiseControls() {
  const parts = roomNoiseParts();
  document.getElementById("noiseEndLive").hidden = !liveAct;
  for (const [key, id] of [
    ["music", "noiseMusic"],
    ["conversation", "noiseConversation"],
    ["crowd", "noiseCrowd"],
    ["live", "noiseLive"],
    ["neighbourhood", "noiseNeighbourhood"],
    ["panels", "noisePanels"],
    ["total", "noiseTotal"]
  ]) {
    document.getElementById(id).textContent = parts[key];
  }
  const select = document.getElementById("quietTableSelect");
  const options =
    '<option value="">No quiet table</option>' +
    Array.from(
      { length: cafe.tables },
      (_, table) => `<option value="${table}">T${table + 1}</option>`
    ).join("");
  if (select.dataset.options !== options) {
    select.dataset.options = options;
    select.innerHTML = options;
  }
  select.value = quietTable === null ? "" : String(quietTable);
  const hold = document.getElementById("walkInHoldButton");
  hold.disabled = walkInsHeldFor <= 0 && walkInHoldCooldown > 0;
  hold.textContent =
    walkInsHeldFor > 0
      ? `Resume walk-ins · ${Math.ceil(walkInsHeldFor)}s held`
      : walkInHoldCooldown > 0
        ? `Door hold ready in ${Math.ceil(walkInHoldCooldown)}s`
        : "Pause new walk-ins · 12s";
  const parties = new Map();
  for (const guest of customers.filter(isSeated)) {
    if (guest.type !== "social" || guest.table === quietTable) continue;
    if (!parties.has(guest.partyId)) parties.set(guest.partyId, guest);
  }
  const list = document.getElementById("noisePartyActions");
  const key = [...parties.values()]
    .map((guest) => `${guest.partyId}:${guest.id}:${guest.table}:${guest.quietFor > 0}`)
    .join("|");
  if (list.dataset.key !== key || !list.innerHTML) {
    list.dataset.key = key;
    list.innerHTML =
      [...parties.values()]
        .map(
          (guest) =>
            /* HTML */ `<button
              id="noiseParty-${guest.partyId}"
              onclick="askPartyQuiet(${guest.id})"
              title="Ask ${esc(guest.name)}'s party to quiet down; costs 5 mood per guest"
            ></button>`
        )
        .join("") || '<p class="muted">No loud parties to quiet down.</p>';
  }
  for (const guest of parties.values()) {
    const button = document.getElementById(`noiseParty-${guest.partyId}`);
    if (!button) continue;
    button.disabled = guest.quietFor > 0;
    const label =
      guest.quietFor > 0
        ? `T${guest.table + 1} · quiet ${Math.ceil(guest.quietFor)}s`
        : `Quiet T${guest.table + 1} · 12s`;
    if (button.textContent !== label) button.textContent = label;
  }
}

function connectionKey(effect) {
  return `${effect.kind}:${[effect.a.table, effect.b.table].sort((a, b) => a - b).join(":")}`;
}

function showNeighbourReaction(customer, kind, sourceId = null) {
  const current = neighbourReactions.get(customer.id);
  if (
    current &&
    emergenceClock - current.at < 2.2 &&
    current.kind === "distracted" &&
    kind !== "relief"
  )
    return;
  neighbourReactions.set(customer.id, { kind, sourceId, at: emergenceClock });
}

function trackNeighbourEpisodes(effects, dt) {
  if (dt <= 0) return;
  emergenceClock += dt;
  const groups = new Map();
  for (const effect of effects) {
    if (effect.kind === "annoy") neighbourExposure.set(effect.quiet.id, emergenceClock);
    const parties = [effect.a.partyId ?? effect.a.id, effect.b.partyId ?? effect.b.id].sort(
      (a, b) => a - b
    );
    const key = `${connectionKey(effect)}:${parties.join(":")}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(effect);
  }
  const next = new Map();
  for (const [key, group] of groups) {
    const first = group[0];
    const episode = neighbourEpisodes.get(key) || { duration: 0, recorded: false };
    if (
      !neighbourEpisodes.has(key) &&
      emergenceClock - (neighbourCooldowns.get(key) ?? -Infinity) >= 7
    ) {
      neighbourCooldowns.set(key, emergenceClock);
      connectionFlashes.set(connectionKey(first), { at: emergenceClock });
      const guests = new Map();
      for (const effect of group) {
        for (const [guest, rate, other] of [
          [effect.a, effect.aRate, effect.b],
          [effect.b, effect.bRate, effect.a]
        ]) {
          const existing = guests.get(guest.id);
          if (!existing || rate < existing.rate) guests.set(guest.id, { guest, rate, other });
        }
      }
      for (const { guest, rate, other } of guests.values()) {
        showNeighbourReaction(
          guest,
          rate < 0
            ? "distracted"
            : first.kind === "annoy"
              ? "energy"
              : guest.type === "student" && other.type === "student"
                ? "study"
                : "company",
          other.id
        );
      }
    }
    episode.duration += dt;
    if (!episode.recorded && episode.duration >= 2) {
      episode.recorded = true;
      if (first.kind === "annoy") {
        for (const effect of group)
          emergenceMoments.set(`guest-${effect.quiet.id}`, {
            kind: "distraction",
            priority: 2,
            at: emergenceClock,
            subjectId: effect.quiet.id,
            subjectName: effect.quiet.name,
            sourceId: effect.loud.id,
            tone: "risk",
            chain: {
              cause: `${effect.loud.name}’s nearby conversation`,
              action: null,
              outcome: "Losing focus"
            },
            text: `${effect.quiet.name} was distracted by ${effect.loud.name}'s lively table.`
          });
      } else
        emergenceMoments.set(`company-${key}`, {
          kind: "company",
          priority: 1,
          at: emergenceClock,
          subjectId: first.a.id,
          subjectName: `${first.a.name} + ${first.b.name}`,
          sourceId: first.b.id,
          tone: "good",
          chain: {
            cause: "Nearby company",
            action: null,
            outcome: first.a.type === "student" ? "Studying together" : "Good company"
          },
          text:
            first.a.type === "student" && first.b.type === "student"
              ? `${first.a.name} and ${first.b.name} found a good spot to study near each other.`
              : `${first.a.name} and ${first.b.name} hit it off across neighbouring tables.`
        });
    }
    next.set(key, episode);
  }
  neighbourEpisodes = next;
  for (const [id, reaction] of neighbourReactions)
    if (emergenceClock - reaction.at >= 2.2) neighbourReactions.delete(id);
  for (const [key, flash] of connectionFlashes)
    if (emergenceClock - flash.at >= 2.6) connectionFlashes.delete(key);
}

// Record an observed improvement after an actual seating or quiet intervention.
function noteNeighbourRelief(before, action, followUp) {
  const previous = distractionPressure(before);
  const current = distractionPressure(neighbourLinks());
  for (const [id, effect] of previous) {
    const { guest, source, rate } = effect;
    const remaining = current.get(id)?.rate || 0;
    if (!isSeated(guest) || !neighbourExposure.has(id) || remaining >= rate - 0.001) continue;
    const prior = neighbourRelief.get(id);
    if (prior?.at === emergenceClock && prior.remaining === remaining) continue;
    const outcome = remaining > 0 ? "Distraction eased" : "Distraction stopped";
    neighbourRelief.set(id, { action, followUp, at: emergenceClock, before: rate, remaining });
    showNeighbourReaction(guest, "relief");
    const earlier = emergenceMoments.get(`guest-${id}`);
    emergenceMoments.set(`guest-${id}`, {
      ...earlier,
      kind: "relief",
      priority: 3,
      at: emergenceClock,
      subjectId: id,
      subjectName: guest.name,
      sourceId: source.id,
      tone: "good",
      chain: {
        cause: earlier?.chain?.cause || `${source.name}’s nearby conversation`,
        action,
        outcome
      },
      text: `${action} ${remaining > 0 ? "reduced" : "stopped"} the distraction for ${guest.name}.`
    });
  }
}

// Short room cues explain observed relationships without adding another objective.
function emergenceIcon(kind) {
  const paths = {
    student:
      '<path d="M3 5q5-2 9 1 4-3 9-1v15q-5-2-9 1-4-3-9-1zM12 6v15M6 9h3M15 9h3M6 13h3M15 13h3"/>',
    social: '<path d="M4 4h16v12H9l-5 4zM8 8h8M8 12h5"/>',
    regular: '<path d="M4 8h13v7q0 5-6.5 5T4 15zM17 9h2q5 4-2 6M3 22h17M8 5V2M13 5V2"/>',
    distraction: '<path d="M3 9h4l5-4v14l-5-4H3zM16 8q5 4 0 8M20 4q7 8 0 16"/>',
    company: '<path d="M12 21 4 13C-3 4 8 0 12 7c4-7 15-3 8 6z"/>',
    relief: '<path d="m4 12 5 5L20 6"/>',
    move: '<path d="M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4"/>',
    reputation: '<path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"/>'
  };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${
    paths[kind] || paths.relief
  }</svg>`;
}

function distractionPressure(relationships) {
  const pressure = new Map();
  for (const link of relationships) {
    if (link.kind !== "annoy") continue;
    const guest = link.quiet;
    const rate = Math.max(0, -(link.a.id === guest.id ? link.aRate : link.bRate));
    const prior = pressure.get(guest.id);
    pressure.set(guest.id, { guest, source: link.loud, rate: (prior?.rate || 0) + rate });
  }
  return pressure;
}

function recordEmergenceOutcome(customer, outcome) {
  const key = `guest-${customer.id}`;
  const moment = emergenceMoments.get(key);
  const relief = neighbourRelief.get(customer.id);
  if (!moment) return;
  const label =
    outcome === "happy" ? "Left happy" : outcome === "unserved" ? "Left unserved" : "Left unhappy";
  emergenceMoments.set(key, {
    ...moment,
    kind: outcome === "happy" && relief ? "recovery" : "outcome",
    priority: 4,
    at: emergenceClock,
    tone: outcome === "happy" ? "good" : "risk",
    chain: { ...moment.chain, outcome: label },
    text: `${customer.name} ${label.toLowerCase()}${relief ? ` after ${relief.followUp}` : ""}.`
  });
}

function currentRoomMoment() {
  return [...emergenceMoments.entries()]
    .filter(([, moment]) => moment.kind !== "reputation" && emergenceClock - moment.at < 7)
    .sort((a, b) => b[1].at - a[1].at || b[1].priority - a[1].priority)
    .map(([key, moment]) => ({ key, ...moment }))[0];
}

function focusRoomMoment() {
  const moment = currentRoomMoment();
  if (!moment) return;
  const guest = findCustomer(moment.subjectId);
  openFocus(guest && isSeated(guest) ? "customer" : "community", guest?.id ?? null);
}

function renderRoomFeedback() {
  const notice = document.getElementById("roomStory");
  const moment = currentRoomMoment();
  notice.hidden = !moment;
  if (moment) {
    const label =
      moment.chain?.outcome ||
      { company: "Good company", relief: "Distraction eased", recovery: "Left happy" }[
        moment.kind
      ] ||
      "Losing focus";
    const key = `${moment.key}:${moment.at}:${label}`;
    if (notice.dataset.key !== key) {
      notice.dataset.key = key;
      notice.dataset.tone = moment.tone || (moment.kind === "distraction" ? "risk" : "good");
      const icon =
        moment.tone === "risk" || moment.kind === "distraction"
          ? "distraction"
          : moment.kind === "company"
            ? "company"
            : "relief";
      notice.innerHTML = /* HTML */ `<span class="story-symbol">${emergenceIcon(icon)}</span>
        <span
          ><strong>${esc(label)}</strong
          ><small>${esc(moment.subjectName || moment.chain?.cause || "Nearby tables")}</small></span
        >
        <span aria-hidden="true">↗</span>`;
      notice.setAttribute("aria-label", `${moment.text} Select to inspect.`);
      notice.title = moment.text;
      document.getElementById("roomStoryAnnouncement").textContent = moment.text;
    }
    const age = emergenceClock - moment.at;
    notice.style.opacity = reducedSceneMotion ? "1" : String(Math.min(1, (7 - age) / 0.6));
  }
  const badge = document.getElementById("reputationBadge");
  const labels = { student: "Students", social: "Social guests", regular: "Regulars" };
  const key = JSON.stringify(cafe.rep);
  if (badge.dataset.key !== key) {
    badge.dataset.key = key;
    badge.innerHTML = /* HTML */ `<small>Neighbourhood</small
      ><span class="reputation-mini"
        >${Object.keys(labels)
          .map(
            (type) =>
              `<span title="${labels[type]}: ${cafe.rep[type].toFixed(1)} / 6">${emergenceIcon(
                type
              )}<i><b style="width:${(cafe.rep[type] / 6) * 100}%"></b></i></span>`
          )
          .join("")}</span
      >`;
    badge.setAttribute(
      "aria-label",
      `Neighbourhood reputation. ${Object.keys(labels)
        .map((type) => `${labels[type]} ${cafe.rep[type].toFixed(1)} out of 6`)
        .join(", ")}. See how visits shape future arrivals.`
    );
  }
}

function renderGuestRelationships(customer) {
  const panel = document.getElementById("guestRelationships");
  const relevant = neighbourLinks().filter(
    (link) => link.a.id === customer.id || link.b.id === customer.id
  );
  panel.hidden = !relevant.length;
  const rows = new Map();
  for (const link of relevant) {
    const other = link.a.id === customer.id ? link.b : link.a;
    const affected = link.kind === "annoy" && link.quiet.id === customer.id;
    const label = affected
      ? "Distracted by"
      : link.kind === "annoy"
        ? "Lively company with"
        : "Good company with";
    const key = `${other.partyId}:${label}`;
    if (!rows.has(key))
      rows.set(
        key,
        `<span class="guest-influence" data-tone="${affected ? "risk" : "good"}">${emergenceIcon(
          affected ? "distraction" : "company"
        )}<span>${label} <b>${esc(other.name)}</b></span></span>`
      );
  }
  const markup = [...rows.values()].slice(0, 2).join("");
  if (panel.dataset.key !== markup) {
    panel.dataset.key = markup;
    panel.innerHTML = markup;
  }
}

function communityMarkup() {
  const labels = { student: "Students", social: "Social guests", regular: "Regulars" };
  return /* HTML */ `<div class="community-flow">
      <span>${emergenceIcon("company")}<b>Happy visits</b></span
      ><i>→</i><span>${emergenceIcon("reputation")}<b>Word of mouth</b></span
      ><i>→</i><span>${emergenceIcon("social")}<b>New faces</b></span>
    </div>
    <p>
      Happy visits grow your reputation with that crowd, making them more likely to visit again.
    </p>
    <div class="community-crowds">
      ${Object.entries(labels)
        .map(([type, label]) => {
          const change = cafe.rep[type] - reputationAtOpening[type];
          return `<div>${emergenceIcon(type)}<span><b>${label}</b><meter min="0" max="6" value="${
            cafe.rep[type]
          }" aria-label="${label} reputation"></meter><small>${
            arrivals[type]
          } at the door today</small></span><strong>${change > 0 ? "+" : ""}${change.toFixed(
            1
          )}<small>today</small></strong></div>`;
        })
        .join("")}
    </div>
    <p class="muted">
      Price, the neighbourhood and the current crowd also affect who comes through the door.
    </p>`;
}

function renderReputationSummary() {
  const box = document.getElementById("reputationOutcome");
  box.hidden = !Object.values(arrivals).some((count) => count > 0);
  if (box.hidden) return;
  box.innerHTML = /* HTML */ `<h2>Word gets around</h2>
    <div class="reputation-results">
      ${Object.entries({ student: "Students", social: "Social", regular: "Regulars" })
        .map(([type, label]) => {
          const before = reputationAtOpening[type];
          const after = cafe.rep[type];
          const delta = Math.round((after - before) * 10) / 10;
          return `<div data-tone="${
            delta > 0 ? "good" : delta < 0 ? "risk" : "neutral"
          }">${emergenceIcon(type)}<strong>${delta > 0 ? "+" : ""}${delta.toFixed(
            1
          )}</strong><span>${label}</span><small>${before.toFixed(1)} → ${after.toFixed(
            1
          )}</small></div>`;
        })
        .join("")}
    </div>
    <p class="muted">Growing a crowd’s reputation makes that crowd more likely to return.</p>`;
}

function renderEmergenceSummary() {
  const moments = [...emergenceMoments.values()]
    .sort((a, b) => b.priority - a.priority || b.at - a.at)
    .slice(0, 3);
  document.getElementById("emergenceSummary").hidden = !moments.length;
  document.getElementById("emergenceMoments").innerHTML = moments
    .map((moment) => {
      if (!moment.chain)
        return `<li class="moment-${moment.kind}"><span aria-hidden="true">${emergenceIcon(
          moment.kind === "distraction" ? "distraction" : "relief"
        )}</span><p>${esc(moment.text)}</p></li>`;
      const steps = [
        [moment.kind === "company" ? "company" : "distraction", moment.chain.cause],
        ["move", moment.chain.action],
        [moment.tone === "risk" ? "distraction" : "relief", moment.chain.outcome]
      ].filter(([, label]) => label);
      return `<li class="moment-chain" data-tone="${
        moment.tone === "risk" ? "risk" : "good"
      }"><strong>${esc(moment.subjectName || "Nearby tables")}</strong><div>${steps
        .map(([icon, label]) => `<span>${emergenceIcon(icon)}<small>${esc(label)}</small></span>`)
        .join('<i aria-hidden="true">→</i>')}</div><p>${esc(moment.text)}</p></li>`;
    })
    .join("");
}

function applyNeighborEffects(inside, dt) {
  links = [];
  const effects = neighbourLinks(inside.filter(isSeated));
  trackNeighbourEpisodes(effects, dt);
  const moodRates = new Map();
  for (const effect of effects) {
    const { a, b, aRate, bRate, kind, text } = effect;
    for (const [guest, rate] of [
      [a, aRate],
      [b, bRate]
    ]) {
      const total = moodRates.get(guest.id) || { guest, positive: 0, negative: 0 };
      if (rate > 0) total.positive += rate;
      else total.negative += rate;
      moodRates.set(guest.id, total);
    }
    if (kind === "annoy") {
      effect.quiet.cause = `${effect.loud.name}'s lively table sat too close`;
      effect.loud.boost = "the room had energy";
    } else a.boost = b.boost = effect.boost;
    addLink(a, b, kind, text);
  }
  // Nearby conversation remains meaningful, but four people at one table
  // cannot multiply the same distraction into an instant unhappy departure.
  for (const { guest, positive, negative } of moodRates.values())
    guest.happiness += (Math.min(1.6, positive) + Math.max(-2.5, negative)) * dt;
  return effects;
}

function updateCustomers(dt) {
  const inside = customers.filter((c) => !["leaving", "gone"].includes(c.state));

  noise = roomNoise(inside);

  const neighbours = applyNeighborEffects(inside, dt);
  recordMissionAtmosphere(inside, neighbours, noise, dt);

  customers.forEach((c) => {
    c.quietFor = Math.max(0, (c.quietFor || 0) - dt);
    c.waterFeedback = Math.max(0, (c.waterFeedback || 0) - dt);
    const traits = customerTypes[c.type];

    if (c.state === "walking") {
      if (moveGuestTo(c, { x: c.targetX, y: c.targetY }, dt, 110)) {
        c.state = "waiting";
        c.timer = 0;
      }
    } else if (c.state === "waiting") {
      c.timer += dt;
      c.happiness -= 0.75 * dt;

      if (c.timer >= c.patience) {
        c.happiness -= 20;
        leaveCustomer(c);
      }
    } else if (c.state === "drinking") {
      c.timer += dt;

      // Noise affects customers differently
      if (noiseAtTable(c.table, noise) > traits.noiseTolerance) {
        c.cause = "the café was too noisy";
        c.happiness -= 1.5 * dt;

        if (!c.complaintMade && c.timer > 2) {
          c.complaintMade = true;
          effects.noiseComplaints++;
          addEvent(`A ${c.type} thinks the café is too noisy!`, true);
        }
      }

      if (c.type === "social" && c.table === quietTable) {
        c.happiness -= 1.2 * dt;
        c.cause = "the quiet table did not suit their conversation";
      }

      if (c.type === "student" && cafe.wifi > 0) {
        c.happiness += 0.4 * dt;
      }

      const stayTime = c.visitLength ?? visitDuration(c);
      if (c.happiness < 30 || c.timer >= stayTime) leaveCustomer(c);
      else considerStudentRefill(c);
    } else if (c.state === "leaving") {
      if (moveGuestTo(c, entrance, dt, 130)) c.state = "gone";
    }

    c.happiness = Math.max(0, Math.min(100, c.happiness));
  });

  customers = customers.filter((c) => c.state !== "gone");
}

// CLICK INTERACTIONS

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const scaleX = rect.width / canvas.offsetWidth;
  const scaleY = rect.height / canvas.offsetHeight;
  const drawingScale = Math.min(
    canvas.clientWidth / sceneSize.width,
    canvas.clientHeight / sceneSize.height
  );
  if (drawingScale <= 0) return null;
  const offsetX = (canvas.clientWidth - sceneSize.width * drawingScale) / 2;
  const offsetY = (canvas.clientHeight - sceneSize.height * drawingScale) / 2;
  const x = ((event.clientX - rect.left) / scaleX - canvas.clientLeft - offsetX) / drawingScale;
  const y = ((event.clientY - rect.top) / scaleY - canvas.clientTop - offsetY) / drawingScale;
  return { x, y, inside: x >= 0 && x <= sceneSize.width && y >= 0 && y <= sceneSize.height };
}

function guestAtPoint(point) {
  if (!point?.inside) return null;
  // Match the table and seat drawing order when visible portraits overlap.
  return customers
    .filter(isSeated)
    .sort(
      (a, b) =>
        tablePositions[a.table].y - tablePositions[b.table].y ||
        a.table - b.table ||
        Number(seatedPose(a).foreground) - Number(seatedPose(b).foreground)
    )
    .reverse()
    .find((c) => {
      const bounds = guestBounds(c);
      if (
        point.x < bounds.left ||
        point.x > bounds.right ||
        point.y < bounds.top ||
        point.y > bounds.bottom
      )
        return false;
      const table = tablePositions[c.table],
        art = tableArtwork(c.table),
        asset = sceneAssets[art.name];
      const tableBottom = table.y - 12 + (art.width * asset.crop[3]) / asset.crop[2];
      const hidden =
        !seatedPose(c).foreground &&
        Math.abs(point.x - table.x) < art.width / 2 &&
        point.y >= table.y - 12 &&
        point.y <= tableBottom;
      return !hidden;
    });
}

function dropTableAt(point) {
  if (!point?.inside) return null;
  let best = null,
    distance = Infinity;
  for (let t = 0; t < cafe.tables; t++) {
    const table = tablePositions[t],
      art = tableArtwork(t);
    const left = Math.min(-art.width / 2, ...art.chairs.map((c) => c.x)) - 8;
    const right = Math.max(art.width / 2, ...art.chairs.map((c) => c.x + c.width)) + 8;
    if (
      point.x < table.x + left ||
      point.x > table.x + right ||
      point.y < table.y - 55 ||
      point.y > table.y + 112
    )
      continue;
    const d = Math.hypot(point.x - table.x, point.y - table.y - 25);
    if (d < distance) {
      best = t;
      distance = d;
    }
  }
  return best;
}

function draggingParty() {
  const customer = guestDrag?.active && findCustomer(guestDrag.customerId);
  return customer && isSeated(customer) ? partyOf(customer) : [];
}

function dragMessage() {
  const group = draggingParty();
  if (!group.length) return "";
  const table = guestDrag.target;
  if (table === group[0].table) return "Original table · release here to keep the party in place.";
  if (table == null)
    return `Time held · Moving ${group.length} guests together. Drop on a highlighted table · Escape cancels.`;
  const blocked = tableBlockReason(table, group.length);
  return blocked
    ? `T${table + 1}: ${blocked}. Choose a highlighted table.`
    : `Time held · Release to move ${group.length} guests to T${table + 1} · ${
        activeSeatingPreview()?.label || ""
      } · mood −4 each · drinks kept.`;
}

function updateDragHint() {
  const hint = document.getElementById("dragHint");
  hint.hidden = !guestDrag?.active;
  const message = dragMessage();
  if (hint.textContent !== message) hint.textContent = message;
}

function cancelGuestDrag() {
  const pointerId = guestDrag?.pointerId;
  if (guestDrag?.active) suppressCanvasClick = true;
  guestDrag = null;
  canvas.classList.remove("is-dragging");
  document.getElementById("dragHint").hidden = true;
  if (pointerId != null && canvas.hasPointerCapture(pointerId))
    canvas.releasePointerCapture(pointerId);
}

canvas.addEventListener("pointerdown", (event) => {
  if (!running || event.isPrimary === false || event.button !== 0) return;
  suppressCanvasClick = false;
  const point = canvasPoint(event);
  if (problemAtPoint(point)) return;
  const customer = guestAtPoint(point);
  if (!customer) return;
  guestDrag = {
    pointerId: event.pointerId,
    customerId: customer.id,
    startX: event.clientX,
    startY: event.clientY,
    point,
    active: false,
    target: null
  };
  canvas.setPointerCapture(event.pointerId);
});

canvas.addEventListener("pointermove", (event) => {
  hoveredTable = tableAtPoint(canvasPoint(event));
  if (focus.kind === "waiting") setSeatingPreview(hoveredTable);
  if (!guestDrag || guestDrag.pointerId !== event.pointerId) return;
  if (
    !guestDrag.active &&
    Math.hypot(event.clientX - guestDrag.startX, event.clientY - guestDrag.startY) < 7
  )
    return;
  if (!guestDrag.active) {
    guestDrag.active = true;
    openFocus("customer", guestDrag.customerId);
    canvas.classList.add("is-dragging");
  }
  event.preventDefault();
  guestDrag.point = canvasPoint(event);
  guestDrag.target = dropTableAt(guestDrag.point);
  updateDragHint();
});

canvas.addEventListener("pointerup", (event) => {
  if (!guestDrag || guestDrag.pointerId !== event.pointerId) return;
  const drag = guestDrag;
  const target = dropTableAt(canvasPoint(event));
  if (drag.active) suppressCanvasClick = true;
  cancelGuestDrag();
  if (!drag.active) return;
  if (target == null)
    managerFeedback("Move cancelled. Drop on a highlighted table to move the party.");
  else movePartyTo(drag.customerId, target);
});

canvas.addEventListener("pointerleave", () => {
  hoveredTable = null;
  if (focus.kind === "waiting") setSeatingPreview(null);
});

canvas.addEventListener("pointercancel", () => {
  suppressCanvasClick = !!guestDrag?.active;
  cancelGuestDrag();
});
canvas.addEventListener("lostpointercapture", () => {
  if (guestDrag) cancelGuestDrag();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !guestDrag?.active) {
    const drawer = document.getElementById("sceneStage").dataset.drawer;
    if (drawer) document.getElementById(`${drawer}Toggle`).focus();
    if (drawer || focus.kind !== "none") {
      openFocus("none");
      closeSceneDrawer();
      event.preventDefault();
    }
  }
  if (event.key === "Escape" && guestDrag) {
    suppressCanvasClick = guestDrag.active;
    cancelGuestDrag();
    event.preventDefault();
  }
});

document.addEventListener("pointerdown", (event) => {
  if (!document.getElementById("sceneStage").dataset.drawer) return;
  if (event.target?.closest(".scene-drawer, #attentionToggle, #teamToggle, #journalToggle")) return;
  closeSceneDrawer();
});

canvas.addEventListener("click", (event) => {
  if (suppressCanvasClick) {
    suppressCanvasClick = false;
    return;
  }
  if (!running) return;
  const point = canvasPoint(event);
  if (!point?.inside) return;
  const { x, y } = point;

  const problem = problemAtPoint(point);
  if (problem) {
    openFocus("problem", problem.id);
    return;
  }

  if (
    x >= coffeeMachineArea.x &&
    x <= coffeeMachineArea.x + coffeeMachineArea.width &&
    y >= coffeeMachineArea.y &&
    y <= coffeeMachineArea.y + coffeeMachineArea.height
  ) {
    useCoffeeMachine();
    return;
  }

  const guest = guestAtPoint(point);
  if (guest) {
    if (tickets.some((t) => t.state === "carried")) deliverCoffee(guest);
    openFocus("customer", guest.id);
    return;
  }

  for (let i = 0; i < cafe.tables; i++) {
    const table = tablePositions[i];
    const artwork = tableArtwork(i);

    if (Math.abs(table.x - x) < artwork.width / 2 && y > table.y - 14 && y < table.y + 20) {
      if (carriedTickets().some((t) => findCustomer(t.id)?.table === i)) {
        deliverTrayToTable(i);
        return;
      }
      if (focus.kind === "waiting") {
        const party = waitingParties.find((p) => p.id === focus.id);
        if (party && availableTables(party.size).includes(i)) {
          seatWaiting(party.id, i);
          return;
        }
      }
      openFocus("table", i);
      return;
    }
  }
});

// --------------------
// DRAWING
// --------------------

function drawCircle(x, y, r, color, context = ctx) {
  context.fillStyle = color;
  context.beginPath();
  context.arc(x, y, r, 0, Math.PI * 2);
  context.fill();
}

function prepareSceneCanvas(target) {
  const ratio = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  const width = Math.round(sceneSize.width * ratio);
  const height = Math.round(sceneSize.height * ratio);
  if (target.width !== width || target.height !== height) {
    target.width = width;
    target.height = height;
  }
  const context = target.getContext("2d");
  context.setTransform(width / sceneSize.width, 0, 0, height / sceneSize.height, 0, 0);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return context;
}

// Width determines height so none of the source artwork gets stretched.
function drawAsset(name, x, y, width, context) {
  const asset = sceneAssets[name];
  const height = (width * asset.crop[3]) / asset.crop[2];
  context.drawImage(asset.image, ...asset.crop, x, y, width, height);
}

function drawChair(table, chair, context, backOnly = false) {
  context.save();
  context.translate(table.x + chair.x + (chair.mirrored ? chair.width : 0), table.y + chair.y);
  if (chair.mirrored) context.scale(-1, 1);
  if (backOnly) {
    const asset = sceneAssets[chair.asset || "chair"];
    const height = (chair.width * asset.crop[3]) / asset.crop[2];
    // Only the wooden backrest and its two near posts occlude the guest.
    // The cushion and far legs were already painted underneath their body.
    context.beginPath();
    context.rect(0, 0, chair.width, height * 0.24);
    for (const points of [
      [
        [0.29, 0.21],
        [0.37, 0.21],
        [0.26, 1],
        [0.18, 1]
      ],
      [
        [0.83, 0.17],
        [0.91, 0.17],
        [0.95, 0.95],
        [0.87, 0.95]
      ]
    ]) {
      points.forEach(([x, y], index) => {
        if (index === 0) context.moveTo(x * chair.width, y * height);
        else context.lineTo(x * chair.width, y * height);
      });
      context.closePath();
    }
    context.clip();
  }
  drawAsset(chair.asset || "chair", 0, 0, chair.width, context);
  context.restore();
}

function groupedRelationships(effects) {
  const groups = new Map();
  for (const effect of effects) {
    const tables = [effect.a.table, effect.b.table].sort((a, b) => a - b);
    const key = `${tables.join(":")}:${effect.kind}`;
    if (!groups.has(key)) groups.set(key, { ...effect, count: 0 });
    groups.get(key).count++;
  }
  return [...groups.values()];
}

function relationshipCurve(link) {
  // Distraction has a direction: the conversation affects the quieter guest.
  const source = link.kind === "annoy" ? link.loud : link.a;
  const target = link.kind === "annoy" ? link.quiet : link.b;
  const a = tablePositions[source.table];
  const b = tablePositions[target.table];
  return {
    start: { x: a.x, y: a.y + 28 },
    control: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 6 },
    end: { x: b.x, y: b.y + 28 }
  };
}

function pointOnRelationship(curve, t) {
  const u = 1 - t;
  return {
    x: u * u * curve.start.x + 2 * u * t * curve.control.x + t * t * curve.end.x,
    y: u * u * curve.start.y + 2 * u * t * curve.control.y + t * t * curve.end.y,
    angle: Math.atan2(
      u * (curve.control.y - curve.start.y) + t * (curve.end.y - curve.control.y),
      u * (curve.control.x - curve.start.x) + t * (curve.end.x - curve.control.x)
    )
  };
}

function drawRelationshipLines(context, effects, forecast = false) {
  context.save();
  for (const link of groupedRelationships(effects)) {
    const curve = relationshipCurve(link);
    const middle = pointOnRelationship(curve, 0.5);
    const color = link.kind === "annoy" ? "#a55b3e" : "#687946";
    const flash = !forecast && connectionFlashes.get(connectionKey(link));
    const age = flash ? emergenceClock - flash.at : Infinity;
    const fresh = age < 2.6;
    context.strokeStyle = color;
    context.lineWidth = fresh ? 2.7 : 1.6;
    context.globalAlpha = forecast ? 0.8 : fresh ? 0.75 : 0.35;
    context.setLineDash(forecast || link.kind === "annoy" ? [5, 5] : []);
    context.beginPath();
    context.moveTo(curve.start.x, curve.start.y);
    context.quadraticCurveTo(curve.control.x, curve.control.y, curve.end.x, curve.end.y);
    context.stroke();
    context.setLineDash([]);
    if (link.kind === "annoy") {
      const arrow = pointOnRelationship(curve, 0.68);
      context.save();
      context.translate(arrow.x, arrow.y);
      context.rotate(arrow.angle);
      context.beginPath();
      context.moveTo(-5, -4);
      context.lineTo(0, 0);
      context.lineTo(-5, 4);
      context.stroke();
      context.restore();
      if (fresh && !forecast && !reducedSceneMotion) {
        const signal = pointOnRelationship(curve, Math.min(0.9, 0.1 + (age / 2.6) * 0.8));
        drawCircle(signal.x, signal.y, 2.4, color, context);
      }
    }
    context.globalAlpha = 0.95;
    drawCircle(middle.x, middle.y, 9, "#fffaf3", context);
    context.fillStyle = color;
    context.textAlign = "center";
    context.font = "bold 11px sans-serif";
    context.fillText(link.kind === "annoy" ? "!" : "+", middle.x, middle.y + 4);
  }
  context.restore();
}

function drawRoomAtmosphere(context) {
  context.save();
  context.beginPath();
  context.rect(40, 218, 920, 300);
  context.clip();
  const volume = roomNoise();
  context.fillStyle = `rgba(179, 94, 45, ${Math.min(0.07, volume * 0.005)})`;
  context.fillRect(40, 218, 920, 300);
  const sources = new Map();
  for (const c of customers.filter(isSeated)) {
    if (c.type === "social" && !(c.quietFor > 0) && c.table !== quietTable)
      sources.set(c.table, (sources.get(c.table) || 0) + 1);
  }
  for (const [table, count] of sources) {
    const position = tablePositions[table];
    const strength = Math.min(0.22, 0.07 + count * 0.035) * Math.max(0.3, 1 - cafe.sound * 0.2);
    const glow = context.createRadialGradient(
      position.x,
      position.y + 25,
      15,
      position.x,
      position.y + 25,
      220
    );
    glow.addColorStop(0, `rgba(194, 98, 41, ${strength})`);
    glow.addColorStop(1, "rgba(194, 98, 41, 0)");
    context.fillStyle = glow;
    context.fillRect(position.x - 220, position.y - 195, 440, 440);
  }
  context.restore();
}

function drawSeatingGhosts(context, forecast, table, foreground) {
  if (!forecast || forecast.blocked || forecast.table !== table) return;
  context.save();
  context.globalAlpha = 0.45;
  for (const ghost of forecast.ghosts) {
    if (!!tableArtwork(table).chairs[ghost.seatIndex].foreground !== foreground) continue;
    drawCustomerBody(ghost, context);
    context.shadowColor = "#d9a441";
    context.shadowBlur = 14;
    drawCircle(ghost.x, ghost.y + 20, 20, "#d9a44133", context);
    context.shadowBlur = 0;
  }
  context.restore();
}

function updateRoomInsights() {
  const all = groupedRelationships(neighbourLinks());
  const groups = all.slice().sort((a, b) => (b.kind === "annoy") - (a.kind === "annoy"));
  const html =
    groups
      .slice(0, 3)
      .map(
        (link) =>
          /* HTML */ `<button
            class="room-insight ${link.kind}"
            onclick="openFocus('customer', ${link.kind === "annoy" ? link.quiet.id : link.a.id})"
          >
            <span aria-hidden="true">${link.kind === "annoy" ? "!" : "+"}</span>${esc(link.text)}
          </button>`
      )
      .join("") +
    (all.length > 3
      ? `<span class="insight-more">${
          all.length - 3
        } more table connections drawn in the room</span>`
      : "");
  const container = document.getElementById("roomInsights");
  const markup =
    html ||
    '<span class="muted">Seat parties near each other to see who helps or distracts whom.</span>';
  if (container.dataset.key !== markup) {
    container.innerHTML = markup;
    container.dataset.key = markup;
  }
}

// --------------------
// TABLE GLOW + SHOP SPOTS
// --------------------

function withAlpha(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// A crisp floor marker stays readable against the painted wood.
function drawTableGlow(context, table, artwork, color, strong) {
  const bounds = tableFootprint(table, artwork);
  const rx = (bounds.right - bounds.left) / 2 + 8;
  const ry = (bounds.bottom - bounds.top) / 2 + 8;
  context.save();
  context.beginPath();
  context.ellipse(
    (bounds.left + bounds.right) / 2,
    (bounds.top + bounds.bottom) / 2,
    rx,
    ry,
    0,
    0,
    Math.PI * 2
  );
  context.fillStyle = withAlpha(color, strong ? 0.18 : 0.09);
  context.fill();
  context.strokeStyle = "#fffaf0";
  context.lineWidth = strong ? 8 : 6;
  context.stroke();
  context.strokeStyle = color;
  context.lineWidth = strong ? 4 : 2.5;
  context.stroke();
  context.restore();
}

const shopCosts = { tables: 40 };
let shopHotspots = [],
  shopHover = null,
  shopFlash = null;

function drawPill(context, x, y, text, state) {
  context.save();
  context.font = "600 13px -apple-system, Segoe UI, sans-serif";
  const w = context.measureText(text).width + 52;
  const h = 36;
  const cx = Math.max(w / 2 + 8, Math.min(sceneSize.width - w / 2 - 8, x));
  const left = cx - w / 2;
  const top = y - h / 2;
  const active = state === "hover";
  const disabled = state === "disabled";
  const accent = disabled ? "#766755" : "#59633d";

  context.shadowColor = "rgba(61, 48, 37, 0.22)";
  context.shadowBlur = 5;
  context.shadowOffsetY = 2;
  context.fillStyle = active ? "#59633d" : "#fffaf0";
  context.beginPath();
  context.roundRect(left, top, w, h, 8);
  context.fill();
  context.shadowColor = "transparent";
  context.strokeStyle = active ? "#fffaf0" : accent;
  context.lineWidth = active ? 2.5 : 1.5;
  context.stroke();

  drawCircle(left + 18, y, 10, active ? "#fffaf0" : accent, context);
  context.fillStyle = active ? "#59633d" : "#fffaf0";
  context.font = "600 16px sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(disabled ? "−" : "+", left + 18, y + 1);
  context.font = "600 13px -apple-system, Segoe UI, sans-serif";
  context.fillStyle = active ? "#fffaf0" : disabled ? "#766755" : "#3d3025";
  context.textAlign = "left";
  context.fillText(text, left + 35, y + 1);
  context.restore();
  return { x: left, y: top, w, h };
}

// Setup only: named purchase tags identify the next available upgrades.
function drawShopSpots(context) {
  shopHotspots = [];
  const labels = { tables: "Table" };
  const add = (kind, x, y, w, h, tagY, ghost) => {
    const cost = shopCosts[kind];
    const affordable = cafe.budget >= cost;
    const hover = shopHover === kind;
    context.save();
    context.globalAlpha = hover ? 0.9 : 0.55;
    ghost();
    context.restore();
    const tag = drawPill(
      context,
      x,
      tagY,
      `${labels[kind]} · $${cost}`,
      !affordable ? "disabled" : hover ? "hover" : "idle"
    );
    shopHotspots.push({ kind, cost, x: x - w / 2, y: y - h / 2, w, h, tag });
  };
  if (cafe.tables < 6) {
    const t = tablePositions[cafe.tables],
      art = tableArtwork(cafe.tables);
    drawTableGlow(context, t, art, "#59633d", shopHover === "tables");
    add("tables", t.x, t.y + 40, art.width, 110, t.y + 40, () =>
      drawAsset(art.name, t.x - art.width / 2, t.y - 12, art.width, context)
    );
  }
  if (shopFlash && performance.now() < shopFlash.until) {
    context.save();
    context.font = "600 20px Georgia, serif";
    context.textAlign = "center";
    context.fillStyle = "#fffaf0";
    context.strokeStyle = "rgba(61,48,37,.7)";
    context.lineWidth = 4;
    context.strokeText(shopFlash.text, shopFlash.x, shopFlash.y);
    context.fillText(shopFlash.text, shopFlash.x, shopFlash.y);
    context.restore();
  }
}

function shopPoint(event) {
  const r = event.currentTarget.getBoundingClientRect();
  return {
    x: ((event.clientX - r.left) * sceneSize.width) / r.width,
    y: ((event.clientY - r.top) * sceneSize.height) / r.height
  };
}
function shopHit(p) {
  const contains = (bounds) =>
    p.x >= bounds.x && p.x <= bounds.x + bounds.w && p.y >= bounds.y && p.y <= bounds.y + bounds.h;
  // Tags take priority when their edges overlap a nearby object's hit area.
  return shopHotspots.find((h) => h.tag && contains(h.tag)) || shopHotspots.find(contains);
}

const setupCanvasEl = document.getElementById("setupCanvas");
setupCanvasEl.addEventListener("pointermove", (event) => {
  const hit = shopHit(shopPoint(event));
  const next = hit ? hit.kind : null;
  setupCanvasEl.style.cursor = hit ? "pointer" : "default";
  if (next !== shopHover) {
    shopHover = next;
    updateSetupPreview();
  }
});
setupCanvasEl.addEventListener("pointerleave", () => {
  shopHover = null;
  updateSetupPreview();
});
setupCanvasEl.addEventListener("click", (event) => {
  const hit = shopHit(shopPoint(event));
  if (!hit) return;
  const before = cafe.budget;
  buyUpgrade(hit.kind, hit.cost);
  const bought = cafe.budget < before;
  shopFlash = {
    text: bought ? `\u2212$${hit.cost}` : "Not enough money",
    x: hit.x + hit.w / 2,
    y: hit.y - 8,
    until: performance.now() + 1400
  };
  updateSetupPreview();
  setTimeout(updateSetupPreview, 1450);
});

// Purchases have a visible home in both the shop preview and the live room.
const roomUpgradeLayout = {
  sound: { x: 214, y: 9, width: 14, gap: 7 },
  wifi: { x: 607, baseline: 184, width: 31 }
};

function drawRoomUpgrades(context) {
  context.save();
  const panel = roomUpgradeLayout.sound;
  const panelArt = sceneAssets.soundUpgrade;
  const panelHeight = (panel.width * panelArt.crop[3]) / panelArt.crop[2];
  for (let i = 0; i < Math.min(3, cafe.sound); i++) {
    const x = panel.x + i * (panel.width + panel.gap);
    if (panelArt.image?.width) drawAsset("soundUpgrade", x, panel.y, panel.width, context);
    else {
      context.fillStyle = "#805f43";
      context.fillRect(x, panel.y, panel.width, panelHeight);
      context.fillStyle = "#7c8264";
      context.fillRect(x + 1.5, panel.y + 1.5, panel.width - 3, panelHeight - 3);
    }
  }
  if (cafe.wifi > 0) {
    const router = roomUpgradeLayout.wifi;
    const routerArt = sceneAssets.wifiUpgrade;
    const height = (router.width * routerArt.crop[3]) / routerArt.crop[2];
    if (routerArt.image?.width)
      drawAsset("wifiUpgrade", router.x, router.baseline - height, router.width, context);
    else {
      context.fillStyle = "#eee1c8";
      context.strokeStyle = "#49372e";
      context.lineWidth = 1;
      context.beginPath();
      context.roundRect(router.x, router.baseline - 8, router.width, 8, 2);
      context.fill();
      context.stroke();
      for (const x of [router.x + 5, router.x + router.width - 5]) {
        context.beginPath();
        context.moveTo(x, router.baseline - 8);
        context.lineTo(x, router.baseline - height);
        context.stroke();
      }
    }
  }
  context.restore();
}

function drawCafe(target = canvas, preview = false) {
  const context = prepareSceneCanvas(target);
  context.clearRect(0, 0, sceneSize.width, sceneSize.height);
  drawAsset("room", 0, 0, sceneSize.width, context);
  drawRoomUpgrades(context);
  const seatingPreview = !preview && activeSeatingPreview();
  if (!preview) {
    drawRoomAtmosphere(context);
    drawRelationshipLines(context, neighbourLinks());
    if (seatingPreview && !seatingPreview.blocked)
      drawRelationshipLines(context, seatingPreview.connections, true);
  }

  const team = preview ? cafe.staff : staff;
  // Draw back to front. Seated heads sit between the chair and the tabletop.
  const layers = tablePositions.slice(0, cafe.tables).map((table, index) => ({
    y: table.y + 35,
    table,
    index
  }));
  if (!preview) {
    customers
      .filter((c) => ["walking", "leaving"].includes(c.state))
      .forEach((customer) => layers.push({ y: customer.y + 18, customer }));
  }
  team.forEach((member, index) =>
    layers.push({
      y: teamMemberPosition(member, index, preview).y,
      member,
      memberIndex: index
    })
  );
  layers.push({ y: teamMemberPosition({}, -1, preview).y, member: {}, memberIndex: -1 });
  layers.sort((a, b) => a.y - b.y);
  for (const layer of layers) {
    if (layer.member) {
      drawTeamMember(layer.member, layer.memberIndex, context, preview);
      continue;
    }
    if (layer.customer) {
      drawCustomerBody(layer.customer, context);
      continue;
    }
    const { table, index } = layer;
    const artwork = tableArtwork(index);
    const trayTarget =
      !preview && carriedTickets().some((t) => findCustomer(t.id)?.table === index);
    const party =
      !preview && focus.kind === "waiting" && waitingParties.find((p) => p.id === focus.id);
    const moving = preview ? [] : draggingParty();
    const destination =
      moving.length && index !== moving[0].table && !tableBlockReason(index, moving.length);
    const dragHover = guestDrag?.active && guestDrag.target === index;
    if (
      trayTarget ||
      (party && availableTables(party.size).includes(index)) ||
      (focus.kind === "table" && focus.id === index) ||
      destination ||
      dragHover
    ) {
      const forecast = party && seatingForecast(party, index);
      let tone =
        forecast?.tone === "risk" ? "#a55b3e" : forecast?.tone === "good" ? "#687946" : "#d9a441";
      if (moving.length)
        tone = dragHover && !destination && index !== moving[0].table ? "#a55b3e" : "#687946";
      drawTableGlow(context, table, artwork, tone, previewTable === index || dragHover);
    }
    // Round tables have opposing side chairs. Rectangles have two per long
    // edge, with front chairs drawn after the tabletop to preserve their backs.
    for (const chair of artwork.chairs.filter((chair) => !chair.foreground)) {
      drawChair(table, chair, context);
    }
    if (!preview) {
      customers
        .filter(
          (c) =>
            c.table === index &&
            !artwork.chairs[c.seatIndex]?.foreground &&
            ["waiting", "drinking"].includes(c.state)
        )
        .forEach((c) => drawCustomerBody(c, context));
    }
    drawSeatingGhosts(context, seatingPreview, index, false);
    drawAsset(artwork.name, table.x - artwork.width / 2, table.y - 12, artwork.width, context);
    if (!preview)
      customers
        .filter(
          (c) =>
            c.table === index && c.state === "drinking" && emergenceClock >= (c.drinkPlacedAt || 0)
        )
        .forEach((c) => {
          const cup = tableDrinkPosition(c);
          context.save();
          context.translate(cup.x, cup.y);
          context.scale(0.62, 0.62);
          drawDrinkIcon(0, 0, c.drink, 1, context);
          context.restore();
        });
    for (const chair of artwork.chairs.filter((chair) => chair.foreground)) {
      if (preview || !occupiedSeatAt(index, artwork.chairs.indexOf(chair)))
        drawChair(table, chair, context);
    }
    drawSeatingGhosts(context, seatingPreview, index, true);
    if (!preview)
      customers
        .filter((c) => c.table === index && artwork.chairs[c.seatIndex]?.foreground && isSeated(c))
        .forEach((c) => drawCustomerBody(c, context));
    for (const chair of artwork.chairs.filter((chair) => chair.foreground)) {
      if (preview || !occupiedSeatAt(index, artwork.chairs.indexOf(chair)))
        drawChair(table, chair, context, true);
    }
    context.textAlign = "center";
    context.fillStyle = "#3d3025";
    context.font = "12px sans-serif";
    const occupied = preview
      ? 0
      : customers.filter((c) => c.table === index && stillInside(c)).length;
    const focused =
      (focus.kind === "table" && focus.id === index) ||
      (focus.kind === "customer" && findCustomer(focus.id)?.table === index);
    const showTableLabel =
      !preview &&
      (focused ||
        hoveredTable === index ||
        trayTarget ||
        !!party ||
        !!destination ||
        dragHover ||
        seatingPreview?.table === index);
    if (showTableLabel)
      context.fillText(
        `T${index + 1} · ${occupied}/${artwork.chairs.length}`,
        table.x,
        table.y + 100
      );
    const booking =
      !preview &&
      reservations.find((r) => r.table === index && ["booked", "blocked"].includes(r.state));
    if (booking && (showTableLabel || (focus.kind === "booking" && focus.id === booking.id))) {
      const tagY = table.y + 34;
      context.fillStyle = "#fffaf3";
      context.fillRect(table.x - 38, tagY - 10, 76, 20);
      context.strokeStyle =
        booking.state === "blocked" ? "#b66f51" : booking.held ? "#59633d" : "#d9cbb5";
      context.lineWidth = 2;
      context.strokeRect(table.x - 38, tagY - 10, 76, 20);
      context.fillStyle = "#3d3025";
      context.textAlign = "center";
      context.font = "11px sans-serif";
      context.fillText(
        `🔖 ${booking.size || 1} · ${Math.max(0, Math.ceil(booking.at - elapsed()))}s`,
        table.x,
        tagY + 4
      );
    }
    if (booking && !showTableLabel && !(focus.kind === "booking" && focus.id === booking.id)) {
      drawCircle(table.x, table.y + 34, 11, "#fffaf3", context);
      context.fillStyle = "#59633d";
      context.font = "13px sans-serif";
      context.fillText("🔖", table.x, table.y + 39);
    }
    if (!preview && index === quietTable) {
      drawCircle(table.x + artwork.width / 2 - 12, table.y + 87, 12, "#fffaf3", context);
      context.fillStyle = "#59633d";
      context.font = "14px sans-serif";
      context.fillText("🤫", table.x + artwork.width / 2 - 12, table.y + 92);
    }
    if (
      !preview &&
      dirtyTables.includes(index) &&
      !staff.some(
        (worker) =>
          worker.job?.kind === "clean" && worker.job.table === index && worker.scene?.arrived
      )
    ) {
      drawCircle(table.x, table.y, 14, "#fffaf3", context);
      context.textAlign = "center";
      drawCloth(context, table.x, table.y + 3, 0, 0.8);
    }
  }

  if (preview) drawShopSpots(context);

  if (!preview) {
    context.fillStyle = currentPhase().tint;
    context.fillRect(0, 0, sceneSize.width, sceneSize.height);
  }

  if (!preview) drawProblems(context);

  if (!preview) drawBrewStation(context);
}

let artworkLoaded = false;
assetsReady.then(() => {
  artworkLoaded = Object.values(sceneAssets)
    .filter((asset) => !asset.character && !asset.optional)
    .every((asset) => asset.image?.complete && asset.image.naturalWidth > 0);
  updateSetupPreview();
});

// Reuse the scene's cropped furniture artwork in the clickable shop card.
function drawShopTable() {
  const target = document.getElementById("shopTableCanvas");
  if (!target || !artworkLoaded) return;
  const ratio = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  target.width = Math.round(240 * ratio);
  target.height = Math.round(164 * ratio);
  const context = target.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, 240, 164);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const art = tableArtwork(Math.min(cafe.tables, 5));
  const table = { x: 120, y: 52 };
  for (const chair of art.chairs.filter((c) => !c.foreground)) drawChair(table, chair, context);
  drawAsset(art.name, table.x - art.width / 2, table.y - 12, art.width, context);
  for (const chair of art.chairs.filter((c) => c.foreground)) drawChair(table, chair, context);
}

// Show both barista illustrations on the hiring card.
function drawShopBaristas() {
  const target = document.getElementById("shopBaristaCanvas");
  if (!target || !artworkLoaded) return;
  const ratio = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  target.width = Math.round(240 * ratio);
  target.height = Math.round(164 * ratio);
  const context = target.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, 240, 164);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const candidate = nextHire();
  const portraits = candidate ? [candidate] : cafe.staff;
  portraits.forEach((member, index) => {
    const name = staffSprite(member),
      asset = sceneAssets[name];
    if (!asset?.crop || !asset.image.width) return;
    const x = 120 + (index - (portraits.length - 1) / 2) * 55;
    const width = (150 * asset.crop[2]) / asset.crop[3];
    drawAsset(name, x - width / 2, 8, width, context);
  });
}

function updateSetupPreview() {
  const preview = document.getElementById("setupCanvas");
  if (preview && artworkLoaded) {
    drawCafe(preview, true);
    drawShopTable();
    drawShopBaristas();
  }
  for (const key of ["tables", "wifi", "sound"]) {
    const label = document.getElementById(`preview${key[0].toUpperCase()}${key.slice(1)}`);
    if (label) label.textContent = cafe[key];
  }
  const day = document.getElementById("setupDay");
  if (day) day.textContent = cafe.day;
}

// Draw complete seated artwork around the chair cushion. A missing sheet uses
// the intact original sprite, so fallback artwork never gets squashed into legs.
function seatedGeometry(name, height, view = "side") {
  const asset = sceneAssets[`${name}${view === "table" ? "Table" : ""}Seated`];
  if (!asset?.image?.width) return null;
  return {
    asset,
    height: height * 0.86,
    width: (height * 0.86 * asset.crop[2]) / asset.crop[3],
    anchorX: asset.anchorX,
    anchorY: asset.anchorY
  };
}
function drawSeatedCharacter(
  name,
  x,
  seatY,
  height,
  context,
  mirrored,
  motion = {},
  view = "side"
) {
  const geometry = seatedGeometry(name, height, view);
  if (!geometry) {
    drawCharacter(name, x, seatY + height * 0.43, height, context, { mirrored });
    return;
  }
  const { asset, width, height: seatedHeight, anchorX, anchorY } = geometry;
  context.save();
  context.translate(x, seatY);
  if (mirrored) context.scale(-1, 1);
  // Almost imperceptible breathing around the hips, with no oscillating limbs.
  context.rotate(motion.sway || 0);
  context.drawImage(
    asset.image,
    ...asset.crop,
    -width * anchorX,
    -seatedHeight * anchorY,
    width,
    seatedHeight * (1 + (motion.breath || 0))
  );
  context.restore();
}

// A two-leg cutout rig keeps the head and apron stable. Distance sets the
// stride, so pausing, changing pace and arriving never produce in-place skating.
function walkingPose(distance = 0, phase = 0, weight = 1) {
  if (reducedSceneMotion) return { stride: 0, liftLeft: 0, liftRight: 0, bob: 0 };
  const strength = Math.max(0, Math.min(1, weight));
  const cycle = (distance * Math.PI * 2) / 132 + phase;
  const stride = strength ? Math.sin(cycle) * strength : 0;
  return {
    stride,
    liftLeft: Math.max(0, stride) * 1.6,
    liftRight: Math.max(0, -stride) * 1.6,
    bob: (1 - Math.cos(cycle * 2)) * 0.25 * strength
  };
}
function drawCharacter(
  name,
  x,
  feetY,
  height,
  context,
  { phase = 0, walking = false, distance = 0, mirrored = false, action = null, walkWeight = 1 } = {}
) {
  const asset = sceneAssets[name];
  if (!asset?.crop || !asset.image.width) return;
  const width = (height * asset.crop[2]) / asset.crop[3];
  const sw = asset.image.width,
    sh = asset.image.height;
  const pose = walking
    ? walkingPose(distance, phase, walkWeight)
    : { stride: 0, liftLeft: 0, liftRight: 0, bob: 0 };
  // Shadows stay on the floor while the feet alternate their contact.
  context.save();
  context.fillStyle = "rgba(56, 42, 27, 0.13)";
  context.beginPath();
  context.ellipse(x, feetY - 1, width * 0.38, 3, 0, 0, Math.PI * 2);
  context.fill();
  context.translate(x, feetY - pose.bob);
  if (mirrored) context.scale(-1, 1);
  context.translate(width * (0.5 - (asset.anchorX ?? 0.5)), 0);
  if (action?.reach > 0 && !walking) {
    // A small lean from the waist keeps the feet planted during work.
    const hip = height * 0.35;
    context.drawImage(asset.image, 0, sh * 0.65, sw, sh * 0.35, -width / 2, -hip, width, hip);
    context.save();
    context.translate(0, -hip);
    context.rotate(action.lean * (mirrored ? -1 : 1));
    context.drawImage(
      asset.image,
      0,
      0,
      sw,
      sh * 0.65,
      -width / 2,
      -height * 0.65,
      width,
      height * 0.65 + 0.7
    );
    context.restore();
  } else if (!walking || reducedSceneMotion || walkWeight <= 0 || !asset.walkLayers) {
    context.drawImage(asset.image, 0, 0, sw, sh, -width / 2, -height, width, height);
  } else {
    const { seam, overlap, split, layers, height: sourceLegHeight } = asset.walkLayers;
    const legHeight = height * (1 - seam);
    const splitX = width * (split - 0.5);
    for (const [index, side] of [-1, 1].entries()) {
      const pivotX = splitX + side * height * 0.035;
      context.save();
      context.translate(pivotX, -legHeight);
      context.rotate(pose.stride * side * 0.085);
      const lift = side < 0 ? pose.liftLeft : pose.liftRight;
      context.drawImage(
        layers[index],
        0,
        0,
        sw,
        sourceLegHeight,
        -width / 2 - pivotX,
        -height * overlap - lift * 0.35,
        width,
        legHeight + height * overlap
      );
      context.restore();
    }
    context.drawImage(
      asset.image,
      0,
      0,
      sw,
      sh * seam,
      -width / 2,
      -height,
      width,
      height * seam + 0.8
    );
  }
  context.restore();
}

function characterVariant(name) {
  return Array.from(name || "").reduce((sum, letter) => sum + letter.codePointAt(0), 0) % 2;
}

function seatedPose(c) {
  const table = tablePositions[c.table],
    chair = tableArtwork(c.table).chairs[c.seatIndex ?? 0];
  const asset = sceneAssets[chair.asset || "chair"];
  const chairHeight = (chair.width * asset.crop[3]) / asset.crop[2];
  const name = c.type === "regular" && characterVariant(c.name) ? "regular2" : c.type;
  return {
    name: chair.foreground ? `${name}Back` : name,
    x: c.x,
    seatY: table.y + chair.y + chairHeight * (chair.foreground ? 0.36 : 0.47),
    height: 122,
    view: tableArtwork(c.table).name === "table" ? "table" : "side",
    foreground: !!chair.foreground,
    mirrored: c.x > table.x
  };
}

function seatedMotion(c) {
  if (reducedSceneMotion || c.state === "preview") return {};
  const phase = (Number.isFinite(c.id) ? c.id : characterVariant(c.name)) * 1.7;
  const lively = c.type === "social" && !c.quietFor && c.table !== quietTable;
  const time = emergenceClock;
  const sipPhase = (c.timer + phase) % 8;
  const sip =
    c.state === "drinking" && !c.repeatPending && sipPhase > 5.5 && sipPhase < 7
      ? Math.sin(((sipPhase - 5.5) / 1.5) * Math.PI)
      : 0;
  return {
    breath: Math.sin(time * 1.6 + phase) * 0.0025,
    sway: Math.sin(time * 1.3 + phase) * (lively ? 0.004 : 0.0015),
    sip,
    drink: c.drink
  };
}

function occupiedSeatGeometry(customer) {
  if (!isSeated(customer) && customer.state !== "preview") return null;
  const art = tableArtwork(customer.table);
  const chair = art.chairs[customer.seatIndex ?? 0];
  if (!chair?.foreground || art.name !== "table") return null;
  const name =
    customer.type === "regular" && characterVariant(customer.name) ? "regular2" : customer.type;
  const asset = sceneAssets[`${name}Occupied`];
  if (!asset?.image?.width) return null;
  const empty = sceneAssets[chair.asset || "chair"];
  const chairHeight = (chair.width * empty.crop[3]) / empty.crop[2];
  const height = chairHeight / (1 - asset.chairTop);
  const width = (height * asset.crop[2]) / asset.crop[3];
  const table = tablePositions[customer.table];
  return {
    asset,
    width,
    height,
    left: table.x + chair.x + chair.width / 2 - width / 2,
    top: table.y + chair.y - height * asset.chairTop,
    floor: table.y + chair.y + chairHeight
  };
}
function occupiedSeatAt(table, seatIndex) {
  return customers.some(
    (customer) =>
      customer.table === table &&
      customer.seatIndex === seatIndex &&
      isSeated(customer) &&
      occupiedSeatGeometry(customer)
  );
}

function guestBounds(c) {
  const occupied = occupiedSeatGeometry(c);
  if (occupied)
    return {
      left: occupied.left - 5,
      right: occupied.left + occupied.width + 5,
      top: occupied.top - 5,
      bottom: occupied.floor + 5
    };
  const pose = seatedPose(c);
  const geometry = seatedGeometry(pose.name, pose.height, pose.view);
  const asset = sceneAssets[pose.name];
  const width = geometry?.width ?? (pose.height * asset.crop[2]) / asset.crop[3];
  const height = geometry?.height ?? pose.height;
  const anchorX = geometry ? (pose.mirrored ? 1 - geometry.anchorX : geometry.anchorX) : 0.5;
  const anchorY = geometry?.anchorY ?? 0.57;
  return {
    left: c.x - width * anchorX - 10,
    right: c.x + width * (1 - anchorX) + 10,
    top: pose.seatY - height * anchorY - 5,
    bottom: pose.seatY + height * (1 - anchorY) + 5
  };
}

function drawCustomerBody(c, context) {
  const carried = tickets.find((t) => t.state === "carried" && t.id === c.id);
  if (selectedCustomer === c.id || carried)
    drawCircle(c.x, c.y, 24, carried ? "#f4d183" : "#fffaf3", context);
  if (isSeated(c) || c.state === "preview") {
    const occupied = occupiedSeatGeometry(c);
    if (occupied) {
      context.drawImage(
        occupied.asset.image,
        ...occupied.asset.crop,
        occupied.left,
        occupied.top,
        occupied.width,
        occupied.height
      );
      return;
    }
    const pose = seatedPose(c);
    drawSeatedCharacter(
      pose.name,
      pose.x,
      pose.seatY,
      pose.height,
      context,
      pose.mirrored,
      seatedMotion(c),
      pose.view
    );
    return;
  }
  const name = c.type === "regular" && characterVariant(c.name) ? "regular2" : c.type;
  const targetX = c.state === "leaving" ? entrance.x : c.targetX;
  const phase = Number.isFinite(c.id) ? c.id * 1.7 : characterVariant(c.name) * 1.7;
  drawCharacter(name, c.x, c.y + 24, 122, context, {
    phase,
    walking: ["walking", "leaving"].includes(c.state),
    distance: c.walkDistance || 0,
    mirrored:
      name === "regular"
        ? (c.walkFacing || Math.sign(targetX - c.x)) > 0
        : (c.walkFacing || Math.sign(targetX - c.x)) < 0,
    lively: c.type === "social" && !c.quietFor && c.table !== quietTable
  });
}

function staffHome(member, index) {
  if (index < 0) return { x: 890, y: 340 };
  if (member.rest > 0) return { x: 875, y: 290 + index * 40 };
  return member.role === "floor"
    ? { x: 565 + index * 45, y: 250 }
    : { x: 390 + index * 45, y: 240 };
}

function tableServicePoint(index) {
  const table = tablePositions[index],
    width = tableArtwork(index).width;
  return { x: table.x + width / 2 + 36, y: table.y + 45 };
}

function teamDestination(member, index) {
  const service = (table) => {
    const point = tableServicePoint(table);
    return { x: point.x, y: point.y + (index < 0 ? 60 : [0, 30, -30][index] || 0) };
  };
  const counter = { x: 465 + (index < 0 ? 3 : index) * 35, y: 240 };
  const task = index < 0 ? managerTask : member.assignment;
  const problem = problems.find((p) => p.id === task?.problemId);
  if (problem) {
    const guest = findCustomer(problem.customerId);
    if (problem.table != null || guest) return service(problem.table ?? guest.table);
    return counter;
  }
  if (index < 0 && task?.kind === "restock") return { x: 820, y: 230 };
  const job = member.job;
  if (job) return job.stage === "pickup" ? counter : service(job.table);
  return staffHome(member, index);
}

const characterSpacing = 30;
const furnitureClearance = 8;
let floorNavigation = null;

function navigationFloor() {
  const signature = JSON.stringify(tablePositions.slice(0, cafe.tables));
  if (floorNavigation?.signature === signature) return floorNavigation;
  const furniture = [
    ...tablePositions.slice(0, cafe.tables).map(tableFootprint),
    { left: 365, right: 535, top: 0, bottom: 213 },
    { left: 535, right: 745, top: 0, bottom: 225 },
    { left: 738, right: 777, top: 190, bottom: 246 },
    { left: 901, right: 953, top: 220, bottom: 280 },
    { left: 39, right: 85, top: 92, bottom: 119 },
    { left: 302, right: 339, top: 98, bottom: 121 },
    { left: 34, right: 76, top: 365, bottom: 414 },
    { left: 32, right: 76, top: 472, bottom: 518 },
    { left: 904, right: 963, top: 473, bottom: 518 }
  ];
  const point = (id) => ({ x: 50 + (id % 181) * 5, y: 130 + Math.floor(id / 181) * 5 });
  const open = (p) =>
    p.x >= 50 &&
    p.x <= 950 &&
    p.y >= 130 &&
    p.y <= 510 &&
    !furniture.some(
      (b) =>
        p.x > b.left - furnitureClearance &&
        p.x < b.right + furnitureClearance &&
        p.y > b.top - furnitureClearance &&
        p.y < b.bottom + furnitureClearance
    );
  const ids = Array.from({ length: 181 * 77 }, (_, id) => id).filter((id) => open(point(id)));
  floorNavigation = { signature, furniture, point, open, ids, cells: new Set(ids) };
  return floorNavigation;
}

// Positions refer to feet, so people can pass behind each other in the room.
function movingObstacles(actor) {
  const people = [...staff, managerActor].filter((member) => member !== actor && member.scene);
  return [
    ...people.map((member) => member.scene),
    ...customers
      .filter((guest) => guest !== actor && ["walking", "leaving"].includes(guest.state))
      .map((guest) => ({ x: guest.x, y: guest.y + 24 }))
  ];
}

function clearFloorSegment(a, b, obstacles = []) {
  const floor = navigationFloor();
  const samples = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
  for (let i = 1; i <= samples; i++) {
    const p = { x: a.x + ((b.x - a.x) * i) / samples, y: a.y + ((b.y - a.y) * i) / samples };
    if (!floor.open(p)) return false;
    if (
      obstacles.some((other) => {
        const before = Math.hypot(a.x - other.x, a.y - other.y);
        const after = Math.hypot(p.x - other.x, p.y - other.y);
        return after < characterSpacing - 0.01 && after < before - 0.001;
      })
    )
      return false;
  }
  return true;
}

// Search the floor grid, then remove corners only when the whole segment is clear.
function staffWalkPath(from, destination, obstacles = []) {
  const floor = navigationFloor(),
    { point, cells } = floor;
  const nearest = (target, ids) =>
    ids.reduce((best, id) => {
      const p = point(id),
        b = point(best);
      return (p.x - target.x) ** 2 + (p.y - target.y) ** 2 <
        (b.x - target.x) ** 2 + (b.y - target.y) ** 2
        ? id
        : best;
    });
  if (!floor.ids.length) return [{ ...from }];
  let start = nearest(from, floor.ids);
  if (floor.open(from)) {
    const nearby = [];
    const column = Math.round((from.x - 50) / 5),
      row = Math.round((from.y - 130) / 5);
    for (let y = row - 3; y <= row + 3; y++)
      for (let x = column - 3; x <= column + 3; x++) {
        const id = y * 181 + x;
        if (x >= 0 && x < 181 && cells.has(id) && clearFloorSegment(from, point(id), obstacles))
          nearby.push(id);
      }
    if (!nearby.length) return [{ ...from }];
    start = nearest(from, nearby);
  }
  const blockers = obstacles.map((other) => ({
    ...other,
    radiusSquared:
      Math.max(
        0,
        Math.min(characterSpacing + 2, Math.hypot(from.x - other.x, from.y - other.y)) - 0.001
      ) ** 2
  }));
  const occupied = (p) =>
    blockers.some((other) => (p.x - other.x) ** 2 + (p.y - other.y) ** 2 < other.radiusSquared);
  const candidates = obstacles.length ? floor.ids.filter((id) => !occupied(point(id))) : floor.ids;
  const target = nearest(destination, candidates.length ? candidates : [start]);
  const targetPoint = point(target);
  const estimate = (id) => {
    const p = point(id);
    return (Math.abs(p.x - targetPoint.x) + Math.abs(p.y - targetPoint.y)) / 5;
  };
  const heap = [];
  const push = (entry) => {
    let i = heap.length;
    heap.push(entry);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].score <= entry.score) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = entry;
  };
  const pop = () => {
    const first = heap[0],
      last = heap.pop();
    if (heap.length) {
      let i = 0;
      while (i * 2 + 1 < heap.length) {
        let child = i * 2 + 1;
        if (child + 1 < heap.length && heap[child + 1].score < heap[child].score) child++;
        if (last.score <= heap[child].score) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = last;
    }
    return first;
  };
  const previous = new Map([[start, null]]),
    costs = new Map([[start, 0]]);
  const visited = new Set();
  push({ id: start, score: estimate(start) });
  let end = start;
  while (heap.length) {
    const { id } = pop();
    if (visited.has(id)) continue;
    visited.add(id);
    if (estimate(id) < estimate(end)) end = id;
    if (id === target) {
      end = id;
      break;
    }
    const x = id % 181;
    for (const next of [x > 0 ? id - 1 : -1, x < 180 ? id + 1 : -1, id - 181, id + 181]) {
      if (!cells.has(next) || visited.has(next) || occupied(point(next))) continue;
      const cost = costs.get(id) + 1;
      if (cost >= (costs.get(next) ?? Infinity)) continue;
      costs.set(next, cost);
      previous.set(next, id);
      push({ id: next, score: cost + estimate(next) });
    }
  }
  const path = [];
  for (let id = end; id != null; id = previous.get(id)) path.push(point(id));
  const route = path.reverse(),
    smooth = [route[0]];
  for (let i = 0; i < route.length - 1; ) {
    let next = route.length - 1;
    while (next > i + 1 && !clearFloorSegment(route[i], route[next], obstacles)) next--;
    smooth.push(route[next]);
    i = next;
  }
  return smooth;
}

// Guests use the aisles, with an opening into their own chair at the end.
function moveGuestTo(guest, destination, dt, speed) {
  if (dt <= 0) return false;
  const key = `${destination.x}:${destination.y}`;
  const obstacles = movingObstacles(guest);
  guest.repathIn = Math.max(0, (guest.repathIn || 0) - dt);
  const route = () => {
    const start = { x: guest.x, y: guest.y + 24 };
    const target = { x: destination.x, y: destination.y + 24 };
    guest.departureTable = navigationFloor()
      .furniture.slice(0, cafe.tables)
      .findIndex(
        (box) =>
          start.x > box.left - furnitureClearance &&
          start.x < box.right + furnitureClearance &&
          start.y > box.top - furnitureClearance &&
          start.y < box.bottom + furnitureClearance
      );
    guest.walkPath = staffWalkPath(start, target, obstacles);
    guest.walkPath.push(target);
    guest.repathIn = 0.3;
    guest.walkPathVersion = 2;
  };
  if (guest.walkTarget !== key || guest.walkPathVersion !== 2) {
    guest.walkTarget = key;
    route();
  } else if (guest.blocked && guest.repathIn <= 0) route();
  guest.blocked = false;
  let travel = speed * dt;
  const floor = navigationFloor();
  while (travel > 0 && guest.walkPath.length) {
    const from = { x: guest.x, y: guest.y + 24 };
    const next = guest.walkPath[0],
      dx = next.x - from.x,
      dy = next.y - from.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 0.01) {
      guest.walkPath.shift();
      continue;
    }
    const amount = Math.min(travel, distance, 2);
    const candidate = {
      x: from.x + (dx / distance) * amount,
      y: from.y + (dy / distance) * amount
    };
    if (floor.open(from)) guest.departureTable = -1;
    const chairAccess = guest.walkPath.length === 1;
    const solid = floor.furniture.some((box, index) => {
      if (
        index < cafe.tables &&
        ((chairAccess && index === guest.table) || index === guest.departureTable)
      )
        return false;
      return (
        candidate.x > box.left - furnitureClearance &&
        candidate.x < box.right + furnitureClearance &&
        candidate.y > box.top - furnitureClearance &&
        candidate.y < box.bottom + furnitureClearance
      );
    });
    const person = obstacles.some((other) => {
      const before = Math.hypot(from.x - other.x, from.y - other.y);
      const after = Math.hypot(candidate.x - other.x, candidate.y - other.y);
      return after < characterSpacing - 0.01 && after < before - 0.001;
    });
    if (solid || person) {
      guest.blocked = true;
      break;
    }
    if (Math.abs(dx) > 0.5) guest.walkFacing = Math.sign(dx);
    guest.x = candidate.x;
    guest.y = candidate.y - 24;
    guest.walkDistance = (guest.walkDistance || 0) + amount;
    travel -= amount;
    if (amount >= distance) guest.walkPath.shift();
  }
  return guest.walkPath.length === 0;
}

function clearStandingPosition(preferred, obstacles) {
  const floor = navigationFloor();
  let best = null,
    distance = Infinity;
  for (const id of floor.ids) {
    const p = floor.point(id);
    if (obstacles.some((other) => Math.hypot(p.x - other.x, p.y - other.y) < characterSpacing + 2))
      continue;
    const next = (p.x - preferred.x) ** 2 + (p.y - preferred.y) ** 2;
    if (next < distance) {
      best = p;
      distance = next;
    }
  }
  return best || preferred;
}

function moveTeamMember(member, index, dt) {
  if (dt <= 0) return;
  const destination = teamDestination(member, index);
  const scene = (member.scene ||= {
    ...clearStandingPosition(staffHome(member, index), movingObstacles(member)),
    moving: false,
    arrived: false,
    facing: 1
  });
  const key = `${destination.x}:${destination.y}`;
  const floor = navigationFloor();
  const obstacles = movingObstacles(member);
  if (!floor.open(scene)) {
    const safe = clearStandingPosition(scene, obstacles);
    scene.x = safe.x;
    scene.y = safe.y;
    scene.destination = null;
  }
  scene.repathIn = Math.max(0, (scene.repathIn || 0) - dt);
  if (scene.destination !== key || scene.floorSignature !== floor.signature) {
    scene.destination = key;
    scene.floorSignature = floor.signature;
    scene.goal = staffWalkPath(scene, destination).at(-1);
    scene.path = staffWalkPath(scene, scene.goal, obstacles);
    scene.tripStartedAt = scene.walkDistance || 0;
    scene.arrived = false;
    scene.repathIn = 0.25;
  } else if (
    !scene.arrived &&
    scene.repathIn <= 0 &&
    (!scene.path.length || !clearFloorSegment(scene, scene.path[0], obstacles))
  ) {
    scene.path = staffWalkPath(scene, scene.goal, obstacles);
    scene.repathIn = 0.25;
  }
  let travel = dt * staffWalkSpeed * (member.speed || 1);
  scene.moving = false;
  while (travel > 0 && scene.path.length) {
    const next = scene.path[0],
      dx = next.x - scene.x,
      dy = next.y - scene.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 0.01) {
      scene.path.shift();
      continue;
    }
    const amount = Math.min(travel, distance, 2);
    const candidate = {
      x: scene.x + (dx / distance) * amount,
      y: scene.y + (dy / distance) * amount
    };
    if (!clearFloorSegment(scene, candidate, obstacles)) break;
    if (Math.abs(dx) > 0.1) scene.facing = Math.sign(dx);
    scene.x = candidate.x;
    scene.y = candidate.y;
    scene.walkDistance = (scene.walkDistance || 0) + amount;
    scene.moving = true;
    travel -= amount;
    if (amount >= distance) scene.path.shift();
  }
  scene.arrived = Math.hypot(scene.x - scene.goal.x, scene.y - scene.goal.y) < 0.5;
  scene.moving = scene.moving && !scene.arrived;
  let remaining = 0,
    previous = scene;
  for (const point of scene.path) {
    remaining += Math.hypot(point.x - previous.x, point.y - previous.y);
    previous = point;
  }
  scene.walkWeight = scene.moving
    ? Math.min(
        1,
        Math.max(0, (scene.walkDistance || 0) - (scene.tripStartedAt || 0)) / 18,
        remaining / 24
      )
    : 0;
}

function updateTeamMotion(dt) {
  if (dt <= 0) return;
  staff.forEach((member, index) => moveTeamMember(member, index, dt));
  moveTeamMember(managerActor, -1, dt);
}

function chooseStaffJob(member) {
  const others = staff.filter((worker) => worker !== member);
  const orderTaken = (id) =>
    others.some((worker) => worker.job?.kind === "order" && worker.job.customerId === id);
  const drinkTaken = (ticket) => others.some((worker) => worker.job?.tickets?.includes(ticket));
  const jobs = {
    order: () => {
      const guest = customers.find(
        (c) => needsDrink(c) && !orderTaken(c.id) && !tickets.some((t) => t.id === c.id)
      );
      return (
        guest && {
          kind: "order",
          customerId: guest.id,
          table: guest.table,
          stage: "table",
          time: 0.9,
          total: 0.9
        }
      );
    },
    deliver: () => {
      const first = nextServiceTicket("ready", (ticket) => !drinkTaken(ticket));
      if (!first) return null;
      const guest = findCustomer(first.id);
      const batch = [
        first,
        ...tickets.filter(
          (t) =>
            t !== first &&
            t.state === "ready" &&
            !drinkTaken(t) &&
            findCustomer(t.id)?.table === guest.table &&
            needsDrink(findCustomer(t.id))
        )
      ].slice(0, trayCapacity);
      return {
        kind: "deliver",
        table: guest.table,
        tickets: batch,
        stage: "pickup",
        time: 0.6,
        total: 0.6
      };
    },
    clean: () => {
      const booked = reservations
        .filter((r) => ["booked", "blocked"].includes(r.state))
        .map((r) => r.table);
      const tables = dirtyTables.filter(
        (table) =>
          !customers.some((c) => c.table === table && stillInside(c)) &&
          !problems.some((p) => p.kind === "spill" && p.table === table) &&
          !others.some((worker) => worker.job?.kind === "clean" && worker.job.table === table)
      );
      const table = tables.find((t) => booked.includes(t)) ?? tables[0];
      return table != null && { kind: "clean", table, stage: "table", time: 1.8, total: 1.8 };
    }
  };
  for (const kind of member.role === "floor"
    ? ["deliver", "clean", "order"]
    : ["deliver", "order", "clean"]) {
    const job = jobs[kind]();
    if (job) return job;
  }
  return null;
}

function cancelStaffJob(member) {
  for (const ticket of member.job?.tickets || []) {
    if (tickets.includes(ticket) && ticket.state === "staff-carried") ticket.state = "ready";
  }
  member.job = null;
}

function updateStaffJob(member, dt) {
  const job = member.job;
  if (job.kind === "order") {
    const guest = findCustomer(job.customerId);
    if (!needsDrink(guest) || tickets.some((t) => t.id === job.customerId)) {
      cancelStaffJob(member);
      return;
    }
    job.table = guest.table;
  } else if (job.kind === "deliver") {
    // References keep claimed tickets distinct from a later refill by the same guest.
    job.tickets = job.tickets.filter(
      (t) =>
        tickets.includes(t) &&
        (job.stage === "pickup" ? t.state === "ready" : t.state === "staff-carried") &&
        needsDrink(findCustomer(t.id))
    );
    if (!job.tickets.length) {
      member.job = null;
      return;
    }
    job.table = findCustomer(job.tickets[0].id).table;
  } else if (
    !dirtyTables.includes(job.table) ||
    customers.some((c) => c.table === job.table && stillInside(c))
  ) {
    member.job = null;
    return;
  }
  // If a guest was moved this frame, route to their new table before serving.
  const target = teamDestination(member, staff.indexOf(member));
  if (!member.scene?.arrived || member.scene.destination !== `${target.x}:${target.y}`) return;
  job.time -= dt;
  if (job.time > 0) return;
  if (job.stage === "pickup") {
    // Other drinks for this table can finish while the worker walks to the
    // machine. Fill the tray at pickup rather than making another round trip.
    const extra = tickets.filter(
      (ticket) =>
        ticket.state === "ready" &&
        !job.tickets.includes(ticket) &&
        findCustomer(ticket.id)?.table === job.table &&
        needsDrink(findCustomer(ticket.id)) &&
        !staff.some((other) => other !== member && other.job?.tickets?.includes(ticket))
    );
    job.tickets.push(...extra.slice(0, trayCapacity - job.tickets.length));
    job.tickets.forEach((ticket) => {
      ticket.state = "staff-carried";
    });
    job.stage = "table";
    job.time = 0.75;
    job.total = 0.75;
    member.task = "☕ Delivering";
    return;
  }
  let completed = false;
  if (job.kind === "order") completed = takeOrder(findCustomer(job.customerId), member);
  if (job.kind === "deliver") {
    for (const ticket of job.tickets) {
      const guest = findCustomer(ticket.id);
      if (guest.table !== job.table) continue;
      serve(guest, member);
      completed = true;
    }
  }
  if (job.kind === "clean" && !problems.some((p) => p.kind === "spill" && p.table === job.table)) {
    dirtyTables = dirtyTables.filter((t) => t !== job.table);
    queueActionEffect(
      "complete",
      { at: { x: tablePositions[job.table].x, y: tablePositions[job.table].y + 10 } },
      0.65
    );
    cafeAudio.play("complete");
    addEvent(`${member.name} cleaned a table.`);
    completed = true;
  }
  if (completed)
    member.energy = Math.max(
      0,
      member.energy - (job.kind === "deliver" ? 4 + (job.tickets.length - 1) * 2 : 4)
    );
  cancelStaffJob(member);
  member.cd = 0.3;
  member.task = "Ready";
}

function teamMemberPosition(member, index, preview = false) {
  const actor = index < 0 ? managerActor : member;
  const position = !preview && actor.scene ? actor.scene : staffHome(member, index);
  const task = preview ? null : index < 0 ? managerTask : member.assignment || member.job;
  return { ...position, task };
}

function workerCarriedTickets(member, index) {
  return index < 0
    ? carriedTickets()
    : member.job?.stage === "table"
      ? (member.job.tickets || []).filter(
          (ticket) => tickets.includes(ticket) && ticket.state === "staff-carried"
        )
      : [];
}
function workerArtwork(sprite, activity, carried) {
  const kind = carried.length ? "carry" : activity?.arrived ? activity.kind : null;
  const name = `${sprite}Work${kind}`;
  return sceneAssets[name]?.image?.width ? name : sprite;
}

// Arrival turns the worker toward the person or surface being helped.
function workerFacing(activity, position) {
  if (!activity?.arrived || position.moving) return position.facing;
  const guest = findCustomer(activity.task?.customerId);
  const table = tablePositions[activity.task?.table ?? activity.problem?.table ?? guest?.table];
  const targetX = table?.x ?? (activity.kind === "repair" ? 525 : position.x);
  return Math.sign(targetX - position.x) || position.facing;
}

function workerPresentation(member, index, preview = false) {
  const position = teamMemberPosition(member, index, preview);
  const sprite = index < 0 ? "manager" : staffSprite(member);
  const activity = preview ? null : workerActivity(member, index);
  const carried = preview ? [] : workerCarriedTickets(member, index);
  const artwork = workerArtwork(sprite, activity, carried);
  const direction = workerFacing(activity, position);
  const facesLeft = artwork === sprite && (sprite === "manager" || sprite === "barista");
  const mirrored = direction ? (facesLeft ? direction > 0 : direction < 0) : false;
  return { ...position, artwork, mirrored, activity, carried };
}

function trayDrinkPosition(position, index, slot, count) {
  const { x, y, artwork, mirrored, moving, walkDistance, walkWeight } = position;
  const asset = sceneAssets[artwork];
  const offset = slot - (Math.min(3, count) - 1) / 2;
  if (!artwork?.endsWith("Workcarry") || !asset?.image?.width) {
    return { x: x + 17 + offset * 11, y: y - 45, scale: 0.55 };
  }
  const scale = 114 / asset.sourceHeight;
  const trayX = (asset.trayX - asset.anchorX * asset.sourceWidth) * scale;
  const trayY = (asset.trayY - asset.sourceHeight) * scale;
  const bob = moving ? walkingPose(walkDistance || 0, index + 3, walkWeight ?? 1).bob : 0;
  return {
    x: x + (mirrored ? -trayX : trayX) + offset * 7,
    y: y + trayY - bob - 2,
    scale: 0.4
  };
}

function servingDrinkOrigin(ticket, customer, by) {
  const index = by ? staff.indexOf(by) : -1;
  const member = by || managerActor;
  if (ticket.state === "carried" || (by && ticket.state === "staff-carried")) {
    const position = workerPresentation(member, index);
    const slot = position.carried.indexOf(ticket);
    if (slot >= 0) return trayDrinkPosition(position, index, slot, position.carried.length);
  }
  // Counter service has no visible tray to animate away from.
  return { ...tableDrinkPosition(customer), scale: 0.62 };
}

function drawTeamMember(member, index, context, preview = false) {
  const isManager = index < 0;
  const position = workerPresentation(member, index, preview);
  const { x, y, moving, walkDistance, walkWeight, artwork, mirrored, activity, carried } = position;
  const pose =
    activity && !moving && !carried.length ? actionPose(activity.kind, activity.progress) : null;
  drawCharacter(artwork, x, y, 114, context, {
    phase: index + 3,
    walking: !!moving,
    distance: walkDistance || 0,
    walkWeight: walkWeight ?? 1,
    mirrored,
    action: pose
  });
  if (!preview) drawWorkerActivity(member, index, position, activity, context);
  // A name badge keeps all three employees identifiable at scene scale.
  if (!isManager) {
    context.font = "9px sans-serif";
    context.textAlign = "center";
    context.fillStyle = "#fffaf3";
    context.fillRect(x - 19, y + 3, 38, 13);
    context.fillStyle = "#49372e";
    context.fillText(member.name, x, y + 13);
  }
}

// Action poses have a quiet approach, contact and release instead of a perpetual shake.
const smoothAction = (value) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};
function actionPose(kind, progress) {
  const p = Math.max(0, Math.min(1, Number(progress) || 0));
  const reach = reducedSceneMotion ? 0 : smoothAction(p / 0.2) * smoothAction((1 - p) / 0.2);
  const stroke = reducedSceneMotion
    ? 0
    : Math.sin(p * Math.PI * (kind === "clean" ? 6 : 2)) * reach;
  return { reach, lean: reach ? -0.045 * reach : 0, stroke, progress: p };
}
function workerActivity(member, index) {
  if (member.rest > 0) return { kind: "rest", progress: 1 - member.rest / staffBreakSeconds };
  const task = index < 0 ? managerTask : member.assignment || member.job;
  if (!task) return null;
  const problem = problems.find((p) => p.id === task.problemId);
  const kind = problem
    ? problem.kind === "spill"
      ? "clean"
      : "repair"
    : task.kind === "restock"
      ? "stock"
      : task.kind;
  const total = Math.max(0.01, task.total || task.time || 1);
  const arrived = !!(index < 0 ? managerActor : member).scene?.arrived;
  return {
    kind,
    progress: arrived ? Math.max(0, Math.min(1, 1 - task.time / total)) : 0,
    arrived,
    task,
    problem
  };
}
function tableDrinkPosition(customer) {
  const table = tablePositions[customer.table],
    art = tableArtwork(customer.table);
  const x =
    table.x +
    Math.max(-art.width * 0.32, Math.min(art.width * 0.32, (customer.targetX - table.x) * 0.65));
  return { x, y: table.y + (art.name === "smallTable" ? 9 : customer.seatIndex >= 2 ? 23 : 0) };
}
function queueActionEffect(kind, data, duration) {
  actionEffects.push({ kind, ...data, started: emergenceClock, duration });
  actionEffects = actionEffects.slice(-32);
}
function drawCloth(context, x, y, angle = 0, scale = 1) {
  context.save();
  context.translate(x, y);
  context.rotate(angle);
  context.scale(scale, scale);
  context.lineWidth = 1.1;
  context.strokeStyle = "#665d44";
  context.fillStyle = "#ccd1ab";
  context.beginPath();
  context.moveTo(-10, -5);
  context.quadraticCurveTo(0, -8, 10, -4);
  context.lineTo(8, 5);
  context.quadraticCurveTo(0, 7, -11, 3);
  context.closePath();
  context.fill();
  context.stroke();
  context.strokeStyle = "#929c72";
  context.beginPath();
  context.moveTo(-7, -1);
  context.lineTo(6, 0);
  context.moveTo(-4, 3);
  context.lineTo(5, 4);
  context.stroke();
  context.restore();
}
function drawSteam(context, x, y, phase = 0, amount = 1) {
  context.save();
  context.lineWidth = 1.1;
  context.lineCap = "round";
  const inheritedAlpha = context.globalAlpha;
  for (let i = 0; i < 2; i++) {
    const t = reducedSceneMotion ? 0.45 : (emergenceClock * 0.55 + phase + i * 0.5) % 1;
    context.globalAlpha = inheritedAlpha * 0.65 * amount * Math.sin(Math.PI * t);
    context.strokeStyle = "#fff7e5";
    context.beginPath();
    const base = x + (i - 0.5) * 5;
    context.moveTo(base, y - 2 - t * 8);
    context.bezierCurveTo(base - 3, y - 7 - t * 8, base + 4, y - 8 - t * 8, base, y - 14 - t * 8);
    context.stroke();
  }
  context.restore();
}
function drawTray(context, x, y, drinksOnTray) {
  context.save();
  context.translate(x, y);
  context.fillStyle = "#99784e";
  context.strokeStyle = "#57422e";
  context.lineWidth = 1.2;
  context.beginPath();
  context.ellipse(0, 3, 19, 4, 0, 0, Math.PI * 2);
  context.fill();
  context.stroke();
  drinksOnTray.slice(0, 3).forEach((drink, i, list) => {
    context.save();
    context.translate((i - (list.length - 1) / 2) * 11, -2);
    context.scale(0.55, 0.55);
    drawDrinkIcon(0, 0, drink, 1, context);
    context.restore();
  });
  context.restore();
}
function drawWorkerActivity(member, index, position, activity, context) {
  const { x, y, moving, artwork } = position;
  const illustrated = artwork && artwork !== (index < 0 ? "manager" : staffSprite(member));
  // Drinks stay level while walking and stay attached to their actual carrier.
  const carried = workerCarriedTickets(member, index);
  if (carried.length && illustrated) {
    carried.slice(0, 3).forEach((ticket, slot) => {
      const cup = trayDrinkPosition(position, index, slot, carried.length);
      context.save();
      context.translate(cup.x, cup.y);
      context.scale(cup.scale, cup.scale);
      drawDrinkIcon(0, 0, ticket.drink, 1, context);
      context.restore();
    });
  } else if (carried.length) {
    drawTray(
      context,
      x + 17,
      y - 43,
      carried.map((t) => t.drink)
    );
  }
  // The illustrated hand already holds the cloth, wrench or order pad.
  if (illustrated) return;
  if (!activity || moving || activity.arrived === false) return;
  const pose = actionPose(activity.kind, activity.progress);
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  if (activity.kind === "rest") {
    context.translate(x + 12, y - 46);
    context.scale(0.75, 0.75);
    drawDrinkIcon(0, 0, "tea", 1, context);
    drawSteam(context, 0, -5, index);
    context.restore();
    return;
  }
  if (activity.kind === "clean" && !activity.problem) {
    const table = tablePositions[activity.task.table],
      width = tableArtwork(activity.task.table).width;
    const wipeX = table.x + width * 0.3 + pose.stroke * 8;
    context.globalAlpha = 0.7 + pose.reach * 0.3;
    drawCloth(context, wipeX, table.y + 12, pose.stroke * 0.07);
    context.strokeStyle = "#e8dbbf";
    context.lineWidth = 1.2;
    context.beginPath();
    context.moveTo(wipeX - 15, table.y + 10);
    context.lineTo(wipeX - 5, table.y + 10);
    context.stroke();
  } else if (activity.kind === "order") {
    // An order pad and a short pencil stroke, held close to the barista's hands.
    context.translate(x - 16, y - 45);
    context.rotate(-0.14);
    context.fillStyle = "#fff1d1";
    context.strokeStyle = "#66513a";
    context.lineWidth = 1;
    context.beginPath();
    context.roundRect(-8, -10, 15, 21, 2);
    context.fill();
    context.stroke();
    context.strokeStyle = "#b3a589";
    context.beginPath();
    for (let row = 0; row < 3; row++) {
      context.moveTo(-5, -5 + row * 5);
      context.lineTo(3, -5 + row * 5);
    }
    context.stroke();
    const mark = reducedSceneMotion ? 2 : smoothAction(activity.progress) * 7;
    context.strokeStyle = "#66513a";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(-3 + mark, -7);
    context.lineTo(4 + mark, -15);
    context.stroke();
  } else if (activity.kind === "repair") {
    context.translate(x - 15, y - 43);
    context.rotate(-0.45 + pose.stroke * 0.16);
    context.strokeStyle = "#625a48";
    context.lineWidth = 3;
    context.beginPath();
    context.moveTo(0, 7);
    context.lineTo(0, -5);
    context.stroke();
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(-5, -10);
    context.lineTo(-4, -5);
    context.lineTo(0, -2);
    context.lineTo(4, -5);
    context.lineTo(5, -10);
    context.stroke();
    context.fillStyle = "#cbc6ad";
    context.beginPath();
    context.arc(0, 8, 2, 0, Math.PI * 2);
    context.fill();
  } else if (activity.kind === "stock") {
    context.translate(x - 14, y - 32);
    context.fillStyle = "#c4a272";
    context.strokeStyle = "#6e5437";
    context.lineWidth = 1.2;
    context.beginPath();
    context.roundRect(-12, -12, 24, 20, 2);
    context.fill();
    context.stroke();
    context.fillStyle = "#e8d5aa";
    context.fillRect(-3, -12, 6, 20);
    context.strokeStyle = "#6e5437";
    context.beginPath();
    context.moveTo(-12, -6);
    context.lineTo(12, -6);
    context.stroke();
  }
  context.restore();
}
function drawBrewStation(context) {
  if (problems.some((p) => p.kind === "machine")) return;
  const machine = coffeeMachineArea;
  const cups = tickets.filter((t) => ["brewing", "ready"].includes(t.state)).slice(0, 3);
  cups.forEach((ticket, i) => {
    const x = machine.x + 23 + i * 25,
      y = machine.y + machine.height - 3;
    const filling = ticket.state === "brewing";
    const fill = filling
      ? Math.max(0, Math.min(1, 1 - ticket.timer / drinks[ticket.drink].brew))
      : 1;
    context.save();
    context.translate(x, y);
    context.scale(0.62, 0.62);
    drawDrinkIcon(0, 0, ticket.drink, fill, context);
    context.restore();
    if (filling) {
      context.strokeStyle = ticket.drink === "tea" ? "#9b9d6d" : "#785135";
      context.lineWidth = 1.8;
      context.beginPath();
      context.moveTo(x, y - 16);
      context.lineTo(x, y - 4);
      context.stroke();
      drawSteam(context, x, y - 10, i * 0.3, 0.7);
    } else {
      drawSteam(context, x, y - 7, i * 0.3);
      context.fillStyle = "#6d7a4b";
      context.beginPath();
      context.arc(x + 7, y + 5, 2.2, 0, Math.PI * 2);
      context.fill();
    }
  });
}
function servingDrinkPose(effect, destination, progress) {
  const t = smoothAction(progress);
  const scale = effect.fromScale ?? 0.62;
  return {
    x: effect.from.x + (destination.x - effect.from.x) * t,
    y: effect.from.y + (destination.y - effect.from.y) * t - Math.sin(Math.PI * t) * 5,
    scale: scale + (0.62 - scale) * t
  };
}

function updateActionEffects() {
  for (const effect of actionEffects) {
    if (emergenceClock - effect.started < effect.duration) continue;
    if (effect.kind === "serve" && !effect.soundPlayed) {
      const guest = findCustomer(effect.customerId);
      if (guest?.state === "drinking") cafeAudio.play("cup");
      effect.soundPlayed = true;
    }
  }
  actionEffects = actionEffects.filter(
    (effect) => emergenceClock - effect.started < effect.duration
  );
}

function drawActionEffects(context) {
  for (const effect of actionEffects) {
    const progress = Math.max(0, Math.min(1, (emergenceClock - effect.started) / effect.duration));
    if (progress >= 1) continue;
    context.save();
    if (effect.kind === "serve") {
      if (reducedSceneMotion) {
        context.restore();
        continue;
      }
      const guest = findCustomer(effect.customerId);
      if (!guest || !stillInside(guest)) {
        context.restore();
        continue;
      }
      const pose = servingDrinkPose(effect, tableDrinkPosition(guest), progress);
      context.translate(pose.x, pose.y);
      context.scale(pose.scale, pose.scale);
      drawDrinkIcon(0, 0, effect.drink, 1, context);
    } else if (effect.kind === "complete") {
      const fade = reducedSceneMotion ? 1 : Math.sin(Math.PI * progress);
      context.globalAlpha = fade * 0.85;
      context.strokeStyle = "#f8efd7";
      context.lineWidth = 1.5;
      const spread = reducedSceneMotion ? 6 : 4 + smoothAction(progress) * 6;
      for (const angle of [-0.8, 0.3, 1.5]) {
        const x = effect.at.x + Math.cos(angle) * spread,
          y = effect.at.y + Math.sin(angle) * spread;
        context.beginPath();
        context.moveTo(x - 2, y);
        context.lineTo(x + 2, y);
        context.moveTo(x, y - 2);
        context.lineTo(x, y + 2);
        context.stroke();
      }
    }
    context.restore();
  }
}

function drawDrinkIcon(x, y, drink, fill = 1, context = ctx) {
  const amount = Math.max(0, Math.min(1, Number(fill) || 0));
  context.save();
  context.translate(x, y);
  context.lineWidth = 1.1;
  context.strokeStyle = "#65523c";
  context.fillStyle = "#e5d4b2";
  context.beginPath();
  context.ellipse(0, 6, 10, 2.5, 0, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "#fff4d9";
  context.beginPath();
  context.moveTo(-7, -7);
  context.lineTo(7, -7);
  context.quadraticCurveTo(7, 5, 0, 5);
  context.quadraticCurveTo(-7, 5, -7, -7);
  context.closePath();
  context.fill();
  context.stroke();
  context.beginPath();
  context.moveTo(7, -5);
  context.bezierCurveTo(15, -7, 15, 2, 7, 1);
  context.stroke();
  context.save();
  context.beginPath();
  context.moveTo(-6, -6);
  context.lineTo(6, -6);
  context.quadraticCurveTo(6, 4, 0, 4);
  context.quadraticCurveTo(-6, 4, -6, -6);
  context.closePath();
  context.clip();
  context.fillStyle = drink === "tea" ? "#8a9361" : drink === "latte" ? "#b58958" : "#73513a";
  context.fillRect(-6, 4 - 10 * amount, 12, 10 * amount);
  context.restore();
  context.strokeStyle = "#d8c8a7";
  context.beginPath();
  context.ellipse(0, -7, 7, 1.7, 0, 0, Math.PI * 2);
  context.stroke();
  context.restore();
}

function drawNeighbourReaction(customer, context = ctx) {
  const reaction = neighbourReactions.get(customer.id);
  if (!reaction || emergenceClock - reaction.at >= 2.2) return;
  const age = emergenceClock - reaction.at;
  const negative = reaction.kind === "distracted";
  const color = negative ? "#a55b3e" : "#687946";
  const symbols = { distracted: "!", company: "♡", study: "▤", energy: "♪", relief: "✓" };
  context.save();
  context.globalAlpha = reducedSceneMotion ? 1 : Math.min(1, (2.2 - age) / 0.6);
  // A short signed segment shows the neighbour mood change without a new meter.
  context.beginPath();
  context.arc(
    customer.x,
    customer.y,
    27,
    -Math.PI / 2,
    -Math.PI / 2 + (negative ? -1 : 1) * Math.PI * 0.65,
    negative
  );
  context.strokeStyle = "#fffaf0";
  context.lineWidth = 6;
  context.stroke();
  context.strokeStyle = color;
  context.lineWidth = 3;
  context.stroke();
  const x = customer.x - 30,
    y = customer.y - 24 - (reducedSceneMotion ? 0 : Math.min(4, age * 3));
  drawCircle(x, y, 12, "#fffaf0", context);
  context.strokeStyle = color;
  context.lineWidth = 1.5;
  context.stroke();
  context.fillStyle = color;
  context.font = "bold 14px sans-serif";
  context.textAlign = "center";
  context.fillText(symbols[reaction.kind], x, y + 5);
  context.font = "bold 10px sans-serif";
  context.fillText(negative ? "−" : "+", customer.x + (negative ? -24 : 24), customer.y - 20);
  context.restore();
}

function drawCustomers() {
  customers.filter(isSeated).forEach((c) => {
    const ticket = tickets.find((t) => t.id === c.id);
    const selected = c.id === selectedCustomer;
    const waiting = needsDrink(c);
    const lowPatience =
      (c.state === "waiting" && c.timer / c.patience >= 0.6) ||
      (c.repeatPending && remainingVisit(c) <= 5);
    const lowMood = c.happiness < 50;
    const ready = ticket && ["ready", "carried"].includes(ticket.state);
    // Calm, served guests keep only the expression on their actual face.
    if (lowMood || selected) {
      const faceX = c.x - 32,
        faceY = c.y + 1;
      drawCircle(faceX, faceY, 10, lowMood ? "#f0d6c6" : "#e5ead9");
      ctx.fillStyle = "#49372e";
      ctx.font = "14px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(lowMood ? "☹" : c.happiness >= 60 ? "☺" : "−", faceX, faceY + 5);
    }
    if (selected || lowPatience || lowMood) {
      const remaining =
        c.state === "waiting"
          ? Math.max(0, 1 - c.timer / c.patience)
          : c.repeatPending
            ? remainingVisit(c) / (c.visitLength ?? visitDuration(c))
            : c.happiness / 100;
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#e5d8c2";
      ctx.beginPath();
      ctx.arc(c.x, c.y, 22, 0, 2 * Math.PI);
      ctx.stroke();
      ctx.strokeStyle = remaining > 0.4 ? "#7c8758" : "#b66f51";
      ctx.beginPath();
      ctx.arc(c.x, c.y, 22, -Math.PI / 2, -Math.PI / 2 + remaining * 2 * Math.PI);
      ctx.stroke();
    }
    const bubbleX = c.x,
      bubbleY = c.y - 54;
    const showBubble = c.waterFeedback > 0 || lowMood || (waiting && (selected || lowPatience));
    const brewing = waiting && ticket?.state === "brewing";
    if (showBubble) drawCircle(bubbleX, bubbleY, 17, "#fffaf3");
    ctx.textAlign = "center";
    ctx.fillStyle = "#49372e";
    ctx.font = "17px sans-serif";
    if (c.waterFeedback > 0) ctx.fillText("💧", bubbleX, bubbleY + 6);
    else if (waiting && showBubble) {
      // Brewing remains visible as a small filling cup, without a speech bubble.
      const fill = !ticket
        ? 0
        : brewing
          ? 1 - ticket.timer / drinks[ticket.drink].brew
          : ready
            ? 1
            : 0;
      drawDrinkIcon(bubbleX - 3, bubbleY, c.drink, fill);
      if (showBubble) {
        ctx.font = "12px sans-serif";
        ctx.fillStyle = ready ? "#59633d" : "#98573c";
        ctx.fillText(
          lowPatience && !ready
            ? "!"
            : !ticket
              ? "?"
              : { queued: "◷", brewing: "♨", ready: "✓", carried: "➜", "staff-carried": "➜" }[
                  ticket.state
                ],
          bubbleX + 12,
          bubbleY + 10
        );
      }
    } else if (lowMood) ctx.fillText("!", bubbleX, bubbleY + 6);
    if (c.specialKind && selected) {
      ctx.font = "13px sans-serif";
      ctx.fillText(c.specialKind === "pastry" ? "🥐" : "→", c.x + 29, c.y - 16);
    }
    if (c.type === "social") {
      ctx.font = "14px sans-serif";
      ctx.fillText(c.quietFor > 0 || c.table === quietTable ? "🤫" : "♫", c.x + 29, c.y + 5);
    }
    drawNeighbourReaction(c);
    if (c.id === selectedCustomer || ticket?.state === "carried") {
      ctx.font = "12px sans-serif";
      const label = `${c.name} · T${c.table + 1}`;
      const width = ctx.measureText(label).width + 12;
      ctx.fillStyle = "#fffaf3";
      ctx.fillRect(c.x - width / 2, c.y + 27, width, 19);
      ctx.fillStyle = "#3d3025";
      ctx.fillText(label, c.x, c.y + 41);
    }
  });
  drawActionEffects(ctx);
  floatingNotes.forEach((n) => {
    ctx.globalAlpha = reducedSceneMotion
      ? Math.min(1, n.life / 0.25)
      : Math.min(1, (2 - n.life) / 0.15, n.life / 0.35);
    ctx.fillStyle = "#fffaf3";
    ctx.font = "13px sans-serif";
    const width = ctx.measureText(n.text).width + 12;
    ctx.fillRect(
      n.x - width / 2,
      n.y - (reducedSceneMotion ? 0 : Math.min(8, (2 - n.life) * 7)) - 18,
      width,
      22
    );
    ctx.fillStyle = "#3d3025";
    ctx.fillText(n.text, n.x, n.y - (reducedSceneMotion ? 0 : Math.min(8, (2 - n.life) * 7)) - 2);
  });
  ctx.globalAlpha = 1;
  ctx.textAlign = "left";
  drawDraggedParty();
}

function drawDraggedParty() {
  const group = draggingParty();
  if (!group.length || !guestDrag.point) return;
  const x = Math.max(65, Math.min(sceneSize.width - 65, guestDrag.point.x));
  const y = Math.max(40, Math.min(sceneSize.height - 25, guestDrag.point.y));
  ctx.save();
  ctx.globalAlpha = 0.8;
  group.forEach((c, i) =>
    drawCustomerBody({ ...c, state: "dragging", x: x + (i - (group.length - 1) / 2) * 32, y }, ctx)
  );
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#fffaf3";
  ctx.fillRect(x - 63, y - 48, 126, 21);
  ctx.fillStyle = "#3d3025";
  ctx.font = "12px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`Moving ${group.length} guests`, x, y - 33);
  ctx.restore();
}

// --------------------
// GAME LOOP
// --------------------

function gameLoop(now) {
  if (!running) return;
  syncCafeAudio();

  const dt = paused || guestDrag?.active ? 0 : Math.min((now - lastFrame) / 1000, 0.05) * gameSpeed;
  lastFrame = now;

  timeLeft -= dt;
  spawnTimer += dt;
  updatePhase();

  // Slightly faster arrivals on later challenges
  const interval = Math.max(
    1.8,
    (cafe.successfulShifts === 0 ? 5.5 : Math.max(2.8, 4 - cafe.unlocked * 0.5)) *
      currentPhase().rate *
      getTrend().rate *
      ratingRate() *
      (specialAvailable() ? 0.9 : 1)
  );

  if (spawnTimer >= interval) {
    createCustomer();
    spawnTimer = 0;
  }

  if (!paused && !guestDrag?.active) {
    updateTeamMotion(dt);
    updateOperations(dt);
    updateWaiting(dt);
    updateTickets(dt);
    updateStaff(dt);
    updateRequests(dt);
    updateReservations(dt);
    updateLiveAct(dt);

    updateCustomers(dt);
    floatingNotes.forEach((n) => {
      n.life -= dt;
    });
    floatingNotes = floatingNotes.filter((n) => n.life > 0);
    updateActionEffects();
  }
  checkpointElapsed += dt;
  if (timeLeft > 0 && checkpointElapsed >= 0.75) saveGame();
  drawCafe();
  drawCustomers();

  updateLiveStats();

  if (timeLeft <= 0) {
    endDay();
  } else {
    animationFrameId = requestAnimationFrame(gameLoop);
  }
}

function updateIdentityBar() {
  const room = { student: 0, social: 0, regular: 0 };
  customers.forEach((c) => {
    if (!["leaving", "gone"].includes(c.state)) room[c.type]++;
  });
  for (const t of Object.keys(room)) {
    const el = document.getElementById(`id-${t}`);
    if (el) el.style.flexGrow = 0.4 + cafe.rep[t] + room[t];
  }
}

function updateLiveStats() {
  noise = roomNoise();
  renderNoiseControls();
  renderOperations();
  updateRoomInsights();
  renderRoomFeedback();
  updateIdentityBar();
  updateConcerns();
  updateCarryingBanner();
  document.getElementById("liveNoiseLabel").textContent = `${noise} · ${
    noise > 8 ? "Loud" : noise > 4 ? "Lively" : "Quiet"
  }${walkInsHeldFor > 0 ? ` · 🚪 ${Math.ceil(walkInsHeldFor)}s` : ""}`;
  document.getElementById("roomStatus").dataset.level = noise > 8 ? "loud" : "calm";
  document
    .getElementById("roomStatus")
    .setAttribute("aria-label", `Room noise ${noise}. Open noise controls.`);
  document.getElementById("time").textContent = Math.ceil(Math.max(0, timeLeft));
  document.getElementById("sales").textContent = sales;
  document.getElementById("served").textContent = Object.values(customerSpending).reduce(
    (sum, group) => sum + group.served,
    0
  );
  const mission = activeDayMission || getMission();
  const liveSatisfaction =
    completedVisits > 0 ? Math.round(satisfactionTotal / completedVisits) : 0;
  const liveGoals = missionGoalResults(mission, liveSatisfaction);
  const metGoals = liveGoals.filter((goal) => goal.value >= goal.target).length;
  document.getElementById("happy").textContent = mission.targetType
    ? missionStats[mission.targetType].happy
    : outcomes.happy;
  const missionButton = document.getElementById("missionProgressButton");
  missionButton.textContent = `${
    (dailyFocuses[mission.focus] || dailyFocuses.balanced).icon
  } ${metGoals}/3`;
  missionButton.setAttribute(
    "aria-label",
    `${mission.title}: ${metGoals} of 3 goals met. Open mission goals.`
  );
  document.getElementById("turnedAway").textContent = outcomes.turnedAway;
  document.getElementById("noise").textContent = noise;
  document.getElementById("liveSatisfaction").textContent = mission.targetType
    ? missionExperience(mission)
    : liveSatisfaction;
  document.querySelector(".time-stat").classList.toggle("is-urgent", timeLeft <= 10);
  updateCustomerControls();
}

function missionGoalResults(mission, satisfaction) {
  const values = {
    sales,
    satisfaction,
    happy: outcomes.happy,
    focusExperience: missionExperience(mission),
    focusHappy: missionStats[mission.targetType]?.happy || 0
  };
  return missionGoalDefinitions(mission).map((goal) => ({ ...goal, value: values[goal.key] }));
}

function renderResultGoals(mission, satisfaction) {
  const goals = missionGoalResults(mission, satisfaction);
  document.getElementById("resultGoals").innerHTML = goals
    .map((goal) => {
      const met = goal.value >= goal.target;
      const percent = Math.max(0, Math.min(100, (goal.value / goal.target) * 100));
      return /* HTML */ `<div class="result-goal">
        <div class="goal-line">
          <strong>${goal.label}</strong>
          <span class="${met ? "goal-met" : ""}"
            >${goal.prefix}${goal.value}${goal.suffix} / ${goal.prefix}${goal.target}${goal.suffix}
            · ${met ? "Met" : "Not met"}</span
          >
        </div>
        <progress
          max="100"
          value="${percent}"
          aria-label="${goal.label}"
        >
          ${Math.round(percent)}%
        </progress>
      </div>`;
    })
    .join("");
}

// END OF DAY

function endDay() {
  if (!running) return;
  running = false;
  delete cafe.activeShift;
  cancelGuestDrag();
  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }

  settleOperations();
  // At normal closing, guests who received their drinks check out. Their
  // service still counts even if their leisurely visit had a few seconds left.
  if (timeLeft <= 0)
    customers.filter((c) => c.state === "drinking" && !c.outcomeRecorded).forEach(leaveCustomer);
  cafe.stock = { ...stock };
  // Only completed visits contribute to the outcomes
  const satisfaction = completedVisits > 0 ? Math.round(satisfactionTotal / completedVisits) : 0;

  const mission = activeDayMission || getMission();

  const metGoals = applyLifeResult(missionGoalResults(mission, satisfaction));
  const won = metGoals === 3;
  if (won) cafe.successfulShifts++;
  const runEnded = cafe.lives === 0;

  // Revenue and live expenses carry to the next day
  cafe.budget += sales;
  const wages = shiftPayroll.reduce((sum, item) => sum + item.wage, 0);
  const raises = [];
  for (const paid of shiftPayroll) {
    const member = cafe.staff.find((member) => member.name === paid.name);
    if (!member) continue;
    const before = staffWage(member);
    // Early closing still pays the booked wage, but does not earn full-shift experience.
    if (timeLeft <= 0) member.shifts = completedShifts(member) + 1;
    if (staffWage(member) > before)
      raises.push(`${member.name}: $${staffWage(member)} / shift from tomorrow`);
  }
  document.getElementById("payrollReceipt").innerHTML =
    `<div><span>Service earnings <small>after live expenses</small></span><strong>$${sales}</strong></div>` +
    `<div><span>Team wages <small>paid on opening</small></span><strong>−$${wages}</strong></div>` +
    /* HTML */ `<div class="shift-profit">
      <span>Shift profit</span
      ><strong>${sales - wages < 0 ? "−" : "+"}$${Math.abs(sales - wages)}</strong>
    </div>` +
    (raises.length ? `<p class="raise-notice">↑ ${raises.map(esc).join("<br>")}</p>` : "");

  if (won && cafe.unlocked < missions.length - 1) {
    cafe.unlocked++;
  }

  // Identify actual café visitor mix
  let identity = "a mixed neighborhood café";

  if (arrivals.student > arrivals.social && arrivals.student > arrivals.regular) {
    identity = "a study café";
  } else if (arrivals.social > arrivals.student && arrivals.social > arrivals.regular) {
    identity = "a social café";
  } else if (arrivals.regular > arrivals.student && arrivals.regular > arrivals.social) {
    identity = "a regulars' café";
  }

  const unfinished = customers.filter((c) => !["leaving", "gone"].includes(c.state)).length;

  document.getElementById("resultTitle").textContent = runEnded
    ? "A fresh start awaits."
    : won
      ? "A day well spent."
      : "Every day is a fresh start.";

  document.getElementById("resultMessage").textContent = runEnded
    ? `Day ${cafe.day} · Choose one keepsake and begin again.`
    : won
      ? `Day ${cafe.day} · All three goals met.`
      : metGoals > 0
        ? `Day ${cafe.day} · Some goals met. Keep shaping your café.`
        : `Day ${cafe.day} · Try a new approach tomorrow.`;
  document.getElementById("nextDayButton").innerHTML = `${
    runEnded ? "Choose a keepsake" : "A new day"
  } <span aria-hidden="true">→</span>`;
  renderResultGoals(mission, satisfaction);
  document.querySelectorAll("#results details").forEach((details) => {
    details.open = false;
  });

  document.getElementById("resultCustomers").textContent = `Served & happy: ${outcomes.happy}
Served & unhappy: ${outcomes.unhappy}
Left unserved: ${outcomes.unserved}
Turned away: ${outcomes.turnedAway}
Still inside at closing: ${unfinished}`;

  document.getElementById("resultEffects").textContent = `Wi-Fi interested visitors: ${
    effects.wifiVisitors
  }
Price refusals: ${effects.priceRefusals}
No available tables: ${effects.noSeats}
Noise complaints: ${effects.noiseComplaints}
Guests given water: ${effects.waterGiven}
Parties relocated: ${effects.moves}
Manager interventions: ${effects.interventions}
Requests accepted / declined: ${effects.requestsAccepted} / ${effects.requestsDeclined}
Reservations kept / missed: ${effects.reservationsKept} / ${effects.reservationsMissed}
Neighbourhood today: ${getTrend().title}`;

  document.getElementById("resultIdentity").textContent = `Your café became ${identity}.
Students: ${arrivals.student}
Social customers: ${arrivals.social}
Regulars: ${arrivals.regular}`;

  const lean = Object.keys(cafe.rep).sort((x, y) => cafe.rep[y] - cafe.rep[x])[0];
  document.getElementById("resultIdentity").textContent += `\nReputation now leans toward: ${
    cafe.rep[lean] >= 1 ? lean + "s" : "nobody yet"
  }`;
  document.getElementById("resultStory").textContent =
    story.slice(-12).join("\n") || "A quiet day. Nothing out of the ordinary.";

  renderEmergenceSummary();
  renderReputationSummary();
  const ratingBonus = applyDailyRating(won);
  renderReviews();
  const reward = document.getElementById("missionRatingReward");
  reward.hidden = !won;
  reward.textContent =
    ratingBonus > 0
      ? `${mission.title} completed · +${ratingBonus.toFixed(2)} ★ mission bonus`
      : `${mission.title} completed · rating at ★ ${cafe.rating.toFixed(1)}`;
  document.getElementById("resultEffects").textContent +=
    `\nSupply costs: $${operationsStats.restockCost}\nSpecials served: ${operationsStats.specialSold} ($${operationsStats.specialSales})\nTray deliveries: ${operationsStats.trayServed}\nProblems fixed: ${operationsStats.fixed}\nPrepared drinks wasted: ${operationsStats.waste}\nStock carried forward: ${stock.cups} cups, ${stock.milk} milk, ${stock.pastries} pastries`;
  document.getElementById("resultEffects").textContent +=
    "\n\nSpending by crowd (before supply costs):\n" +
    Object.entries(customerSpending)
      .map(
        ([type, result]) =>
          `${type}: ${result.guests} guests · ${result.served} drinks · $${
            result.revenue
          } · $${(result.guests ? result.revenue / result.guests : 0).toFixed(2)} per guest`
      )
      .join("\n");
  document.getElementById("resultEffects").textContent +=
    `\nStudent follow-up drinks: ${operationsStats.repeatSold} · $${operationsStats.repeatSales} extra revenue`;
  document.getElementById("resultMoney").textContent = cafe.budget;

  if (!runEnded) cafe.day++;
  saveGame();
  showScreen("results");
}

function nextDay() {
  showScreen(cafe.lives === 0 ? "gameOver" : "scenario");
}

// --------------------
// PLAYER MANAGEMENT
// --------------------
function seatOffsets(table) {
  return tableArtwork(table).chairs.map((chair) => ({
    x: chair.x + chair.width / 2,
    y: chair.y + (chair.foreground ? 6 : 19)
  }));
}

function tableBlockReason(table, size, ignoreBooking = null) {
  if (table < 0 || table >= cafe.tables) return "Not purchased yet";
  if (tableArtwork(table).chairs.length < size) return `Too small for ${size} guests`;
  if (customers.some((c) => c.table === table && stillInside(c))) return "Occupied";
  if (problems.some((p) => p.kind === "spill" && p.table === table)) return "Spill needs clearing";
  if (dirtyTables.includes(table)) return "Needs cleaning";
  const booking = activeBookings().find((r) => r !== ignoreBooking && r.table === table);
  return booking ? `Booked for ${booking.who.name}` : "";
}

function availableTables(size, ignoreBooking = null) {
  return Array.from({ length: cafe.tables }, (_, t) => t).filter(
    (t) => !tableBlockReason(t, size, ignoreBooking)
  );
}

function seatingForecast(party, table) {
  const blocked = tableBlockReason(table, party.size);
  if (blocked)
    return {
      table,
      blocked,
      tone: "blocked",
      label: blocked,
      notes: [],
      ghosts: [],
      connections: []
    };
  const ghosts = seatOffsets(table)
    .slice(0, party.size)
    .map((seat, i) => ({
      id: `preview-${i}`,
      partyId: `preview-party-${party.id}`,
      table,
      seatIndex: i,
      name: i === 0 ? party.who.name : `${party.who.name}'s guest ${i + 1}`,
      type: party.type,
      x: tablePositions[table].x + seat.x,
      y: tablePositions[table].y + seat.y,
      state: "preview",
      happiness: 75,
      quietFor: party.quietFor || 0
    }));
  // Walking parties are evaluated at their assigned seats, once they arrive.
  const existing = customers
    .filter(stillInside)
    .filter((c) => party.movingPartyId == null || c.partyId !== party.movingPartyId)
    .map((c) => (c.state === "walking" ? { ...c, x: c.targetX, y: c.targetY } : c));
  const connections = [],
    notes = new Map();
  let rate = 0,
    harm = false,
    benefit = false;
  for (const guest of ghosts) {
    for (const other of existing) {
      const effect = neighbourEffect(guest, other);
      if (!effect) continue;
      connections.push({ a: guest, b: other, ...effect });
      rate += effect.aRate;
      harm ||= effect.aRate < 0 || effect.bRate < 0;
      benefit ||= effect.aRate > 0 || effect.bRate > 0;
      const key = `${other.table}-${effect.kind}`;
      const note =
        effect.kind === "annoy"
          ? guest.type === "student"
            ? `${party.who.name}'s students would be distracted by ${other.name}'s social table (T${
                other.table + 1
              }).`
            : `${other.name} (student, T${other.table + 1}) would be distracted by this party.`
          : `${other.name}'s ${other.type} table (T${other.table + 1}): ${
              guest.type === "student" ? "studying side by side" : "good company for both tables"
            } (+${effect.aRate.toFixed(2)} mood/s${
              guest.type === "social" && cafe.sound > 0 ? "; panels soften the buzz" : ""
            }).`;
      if (!notes.has(key)) notes.set(key, note);
    }
  }
  const beforeNoise = roomNoise(),
    projectedNoise = roomNoise([...existing, ...ghosts]);
  const tableNoise = noiseAtTable(table, projectedNoise);
  const noisy = tableNoise > customerTypes[party.type].noiseTolerance;
  if (noisy)
    notes.set(
      "noise",
      `Noise at this table (${tableNoise}) exceeds this party's comfort (${
        customerTypes[party.type].noiseTolerance
      }); mood falls while drinking.`
    );
  if (table === quietTable)
    notes.set(
      "quiet",
      party.type === "social"
        ? "Quiet table: no social buzz; social guests lose 1.2 mood/s."
        : "Quiet table: 4 less noise and less distraction from neighbours."
    );
  const affected = existing.filter(
    (c) =>
      noiseAtTable(c.table, beforeNoise) <= customerTypes[c.type].noiseTolerance &&
      noiseAtTable(c.table, projectedNoise) > customerTypes[c.type].noiseTolerance
  );
  if (affected.length)
    notes.set(
      "room",
      `Extra room noise would also put ${[...new Set(affected.map((c) => c.name))].join(
        ", "
      )} above their comfort limit.`
    );
  if (!connections.length) notes.set("space", "No neighbouring table effects within range.");
  const quietSocial = table === quietTable && party.type === "social";
  const tone =
    harm || noisy || affected.length || quietSocial ? "risk" : benefit ? "good" : "neutral";
  const label = quietSocial
    ? "Quiet table limits conversation"
    : harm
      ? benefit
        ? "Company & distraction"
        : "Distraction risk"
      : noisy || affected.length
        ? "Noise risk"
        : benefit
          ? "Good company"
          : "No neighbour effects";
  return {
    table,
    blocked: "",
    tone,
    label,
    notes: [...notes.values()],
    ghosts,
    connections,
    rate: rate / party.size,
    beforeNoise,
    projectedNoise,
    tableNoise,
    quietSocial
  };
}

function forecastHeadline(forecast) {
  if (forecast.blocked) return forecast.blocked;
  if (forecast.quietSocial)
    return "Social guests lose their buzz and 1.2 mood/s at this quiet table.";
  const distraction = forecast.connections.find((link) => link.kind === "annoy");
  if (distraction)
    return `${distraction.quiet.name} (${distraction.quiet.type}) would be distracted by ${distraction.loud.name}.`;
  if (forecast.projectedNoise > forecast.beforeNoise && forecast.tone === "risk") {
    return `Noise would rise to ${forecast.projectedNoise}; this could disturb guests.`;
  }
  const company = forecast.connections.find((link) => link.kind === "buzz");
  if (company)
    return company.a.type === "student" && company.b.type === "student"
      ? `Good study company for ${company.b.name}.`
      : `Good company for ${company.b.name}.`;
  return forecast.tone === "risk"
    ? "The room is too noisy for this party."
    : "A little space; no nearby table effects.";
}

function updateSeatingPreviewTip() {
  const tip = document.getElementById("seatingPreviewTip");
  const forecast = running && activeSeatingPreview();
  tip.hidden = !forecast || !!forecast.blocked;
  if (tip.hidden) {
    tip.dataset.key = "";
    return;
  }
  const headline = forecastHeadline(forecast);
  const key = `${forecast.table}:${forecast.tone}:${headline}`;
  if (tip.dataset.key !== key) {
    tip.dataset.key = key;
    tip.dataset.tone = forecast.tone;
    tip.innerHTML = `<strong>Preview · T${forecast.table + 1}</strong><p>${esc(headline)}</p>`;
  }
  const stage = document.getElementById("sceneStage").getBoundingClientRect();
  const rect = canvas.getBoundingClientRect();
  const table = tablePositions[forecast.table];
  const bounds = tip.getBoundingClientRect();
  const x = rect.left - stage.left + (table.x / sceneSize.width) * rect.width;
  const y = rect.top - stage.top + ((table.y + 90) / sceneSize.height) * rect.height;
  tip.style.left = `${Math.max(8, Math.min(x - 120, stage.width - 248))}px`;
  tip.style.top = `${Math.max(8, Math.min(y, stage.height - bounds.height - 8))}px`;
}

function setSeatingPreview(table) {
  const party = focus.kind === "waiting" && waitingParties.find((p) => p.id === focus.id);
  previewTable = party && table != null && !tableBlockReason(table, party.size) ? table : null;
  updateSeatingPreviewTip();
}

function activeSeatingPreview() {
  const group = draggingParty();
  if (group.length && guestDrag.target != null && guestDrag.target !== group[0].table) {
    const c = group[0];
    return seatingForecast(
      {
        id: `move-${c.partyId}`,
        movingPartyId: c.partyId,
        type: c.type,
        size: group.length,
        who: { name: c.name },
        quietFor: c.quietFor
      },
      guestDrag.target
    );
  }
  const party = focus.kind === "waiting" && waitingParties.find((p) => p.id === focus.id);
  return party && previewTable != null ? seatingForecast(party, previewTable) : null;
}

function seatingCards(party) {
  return (
    '<p class="forecast-note">Hover or focus a table to preview. Choose Seat here to confirm.</p>' +
    Array.from({ length: cafe.tables }, (_, table) => {
      const f = seatingForecast(party, table);
      const signed = f.rate > 0 ? "+" : "";
      return /* HTML */ `<article
        class="seating-card ${f.tone}"
        onpointerenter="setSeatingPreview(${table})"
        onpointerleave="setSeatingPreview(null)"
        onfocusin="setSeatingPreview(${table})"
      >
        <div class="seating-card-heading">
          <strong>T${table + 1} · ${tableArtwork(table).chairs.length} seats</strong
          ><span>${esc(f.label)}</span>
        </div>
        <p class="forecast-headline">${esc(forecastHeadline(f))}</p>
        ${f.blocked
          ? ""
          : /* HTML */ `<details class="forecast-details">
              <summary>Why?</summary>
              <ul>
                ${f.notes.map((note) => `<li>${esc(note)}</li>`).join("")}
              </ul>
              <p class="forecast-numbers">
                Neighbour mood / guest: ${signed}${f.rate.toFixed(1)}/s · Room noise:
                ${f.beforeNoise} → ${f.projectedNoise}
              </p>
            </details>`}
        <button
          onclick="seatWaiting(${party.id}, ${table})"
          onfocus="setSeatingPreview(${table})"
          onblur="setSeatingPreview(null)"
          ${f.blocked ? "disabled" : ""}
        >
          ${f.blocked ? "Unavailable" : `Seat here · T${table + 1}`}
        </button>
      </article>`;
    }).join("")
  );
}

function seatParty(type, who, table, size, extra = {}) {
  const partyId = ++partyNumber;
  for (let i = 0; i < size; i++) {
    seatCustomer(type, i === 0 ? who : pickIdentity(type), table, {
      ...extra,
      partyId,
      seatIndex: i,
      patience:
        (extra.patience ?? customerTypes[type].patience) + Math.min(6, Math.max(0, size - 1) * 2)
    });
  }
}

function seatWaiting(id, table) {
  if (!running) return;
  const party = waitingParties.find((p) => p.id === id);
  if (!party || !availableTables(party.size).includes(table)) {
    managerFeedback("That table is occupied, dirty, booked, or too small.");
    return;
  }
  waitingParties = waitingParties.filter((p) => p !== party);
  seatParty(party.type, party.who, table, party.size);
  managerFeedback(
    `You seated ${party.who.name}'s party of ${party.size} at Table ${
      table + 1
    }. Each guest needs a drink.`
  );
  openFocus("none");
  renderWaiting();
}

function renderWaiting() {
  updateAttentionBadge();
  const list = document.getElementById("waitingList");
  const key = waitingParties.map((p) => p.id).join(",");
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    list.innerHTML =
      waitingParties
        .map(
          (p) =>
            /* HTML */ `<button
              class="attention-item"
              onclick="openFocus('waiting', ${p.id})"
            >
              <strong>🚪 ${esc(p.who.name)} · ${p.size} guests</strong
              ><small id="wait-${p.id}">${Math.ceil(p.wait)}s</small>
            </button>`
        )
        .join("") || '<p class="muted empty">No one waiting</p>';
  }
  waitingParties.forEach((p) => {
    const timer = document.getElementById(`wait-${p.id}`);
    if (timer) timer.textContent = `${Math.max(0, Math.ceil(p.wait))}s`;
  });
}

function updateWaiting(dt) {
  waitingParties.forEach((p) => {
    p.wait -= dt;
  });
  waitingParties
    .filter((p) => p.wait <= 0)
    .forEach((p) => {
      outcomes.turnedAway += p.size;
      effects.noSeats += p.size;
      addEvent(`${p.who.name}'s party of ${p.size} left the waiting list.`, true);
    });
  waitingParties = waitingParties.filter((p) => p.wait > 0);
  if (focus.kind === "waiting" && !waitingParties.some((p) => p.id === focus.id)) openFocus("none");
  renderWaiting();
}

function managerFeedback(message) {
  document.getElementById("actionFeedback").textContent = message;
  story.push(message);
  addEvent(message);
  updateCustomerControls();
  updateLiveStats();
  renderWaiting();
}

function togglePause() {
  if (!running) return;
  paused = !paused;
  syncCafeAudio();
  renderPauseButton();
  managerFeedback(
    paused
      ? "Paused. You can seat, move, and plan while time is stopped."
      : "The café is running again."
  );
}

function partyOf(c) {
  return customers.filter((x) => x.partyId === c.partyId && stillInside(x));
}

function updateManagerControls(c) {
  const group = partyOf(c);
  const options = availableTables(group.length);
  const select = document.getElementById("moveTable");
  const markup = options
    .map((t) => `<option value="${t}">T${t + 1} · ${tableArtwork(t).chairs.length} seats</option>`)
    .join("");
  if (select.dataset.options !== markup) {
    select.innerHTML = markup || '<option value="">No free table</option>';
    select.dataset.options = markup;
  }
  document.getElementById("moveButton").disabled = !options.length;
  const calmButton = document.getElementById("calmButton");
  calmButton.disabled = c.type !== "social" || c.quietFor > 0 || c.table === quietTable;
  calmButton.title =
    c.table === quietTable
      ? "Already at the quiet table"
      : c.quietFor > 0
        ? `${Math.ceil(c.quietFor)}s of quiet remaining`
        : "12 seconds of quiet; costs 5 mood per guest";
  const calmLabel =
    c.table === quietTable
      ? "🤫 Quiet table"
      : c.quietFor > 0
        ? `🤫 Quiet · ${Math.ceil(c.quietFor)}s`
        : "🤫 Ask for quiet";
  if (calmButton.textContent !== calmLabel) calmButton.textContent = calmLabel;
  document.getElementById("refundButton").disabled = c.refunded || cafe.budget + sales < 3;
  document.getElementById("finishButton").disabled = group.some((x) => x.state !== "drinking");
  const ticket = tickets.find((t) => t.id === c.id);
  document.getElementById("priorityButton").hidden =
    !needsDrink(c) || (!!ticket && ticket.state !== "queued");
  document.getElementById("calmButton").hidden = c.type !== "social";
  const help = document.getElementById("helpDrinkButton");
  help.hidden = !ticket || !["ready", "carried"].includes(ticket.state);
  help.textContent =
    ticket?.state === "carried" ? "✓ Deliver to " + c.name : "☕ Pick up " + c.drink;
  const carrying = tickets.find((t) => t.state === "carried");
  help.disabled =
    !!managerTask ||
    (!!carrying && carrying.id !== c.id && carriedTickets().length >= trayCapacity);
  const issue = c.repeatPending
    ? `Another ${c.drink} requested. Checkout in ${Math.ceil(
        remainingVisit(c)
      )}s; serving it won't extend the visit.`
    : c.state === "waiting"
      ? ""
      : noiseAtTable(c.table) > customerTypes[c.type].noiseTolerance
        ? "Too noisy here. Use the noise controls, a quiet table, or a different seat."
        : "";
  document.getElementById("customerIssue").textContent = issue;
  renderGuestRelationships(c);
}

function movePartyTo(customerId, table) {
  if (!running) return;
  const c = findCustomer(customerId);
  if (!c || !isSeated(c)) return;
  const group = partyOf(c);
  if (c.table === table) return;
  const blocked = tableBlockReason(table, group.length);
  if (blocked) {
    managerFeedback(`Can't move to T${table + 1}: ${blocked.toLowerCase()}.`);
    return;
  }
  const old = c.table;
  const beforeNeighbours = neighbourLinks();
  group.forEach((x, i) => {
    const offset = seatOffsets(table)[i];
    x.table = table;
    x.seatIndex = i;
    x.x = x.targetX = tablePositions[table].x + offset.x;
    x.y = x.targetY = tablePositions[table].y + offset.y;
    x.happiness = Math.max(0, x.happiness - 4);
  });
  if (!dirtyTables.includes(old)) dirtyTables.push(old);
  noteNeighbourRelief(
    beforeNeighbours,
    `Moving ${c.name}'s party`,
    `you moved ${c.name}'s party away from distractions`
  );
  effects.moves++;
  managerFeedback(
    `Moved ${c.name}'s party to T${table + 1}. Mood −4 each; orders kept. Clean T${
      old + 1
    } for the next guests.`
  );
  renderBoard();
}

function moveSelectedParty() {
  const value = document.getElementById("moveTable").value;
  if (value !== "") movePartyTo(selectedCustomer, Number(value));
}

function customerAction(action) {
  if (!running) return;
  const c = findCustomer(selectedCustomer);
  if (!c || !isSeated(c)) return;
  if (action === "calm") {
    askPartyQuiet(c.id);
    return;
  } else if (action === "refund" && !c.refunded && cafe.budget + sales >= 3) {
    sales -= 3;
    c.refunded = true;
    c.happiness = Math.min(100, c.happiness + 25);
    addFloat(c, "+25 mood · −$3");
    c.boost = "the manager offered a refund";
    managerFeedback(
      `You offered ${c.name} a $3 goodwill refund. Mood +25, up to 100. Noise still needs attention.`
    );
  } else if (action === "priority" && needsDrink(c)) {
    takeOrder(c);
    const t = tickets.find((t) => t.id === c.id);
    if (t) {
      if (t.state !== "queued") {
        managerFeedback("This drink is already in progress.");
        return;
      }
      tickets.forEach((ticket) => {
        ticket.priority = ticket === t;
      });
      tickets = [t, ...tickets.filter((x) => x !== t)];
      addFloat(c, "↑ Order first");
      managerFeedback(`${c.name} is first in the queue. Brewing drinks finish first.`);
    }
  } else if (action === "finish" && partyOf(c).every((x) => x.state === "drinking")) {
    partyOf(c).forEach((x) => {
      x.happiness = Math.max(0, x.happiness - 8);
      x.cause = "the manager asked for the table back";
      leaveCustomer(x);
    });
    managerFeedback(
      `The party finished early. Mood −8 each; the table needs cleaning. Their final mood determines the review.`
    );
  } else return;
  effects.interventions++;
}

function bookingControls(r) {
  const choices = Array.from({ length: cafe.tables }, (_, t) => t).filter(
    (t) =>
      t !== r.table &&
      tableArtwork(t).chairs.length >= (r.size || 1) &&
      !activeBookings().some((other) => other !== r && other.table === t)
  );
  return (
    /* HTML */ `<div class="table-actions">${choices
      .map(
        (t) =>
          /* HTML */ `<button onclick="reassignBooking(${r.id}, ${t})">
            Move booking to T${t + 1}${tableOpen(t) ? " · ready" : " · occupied/dirty"}
          </button>`
      )
      .join("")}` + `<button onclick="cleanBooking(${r.id})">Clean booked table</button></div>`
  );
}

function reassignBooking(id, table) {
  if (!running) return;
  const r = activeBookings().find((r) => r.id === id);
  if (
    !r ||
    table < 0 ||
    table >= cafe.tables ||
    tableArtwork(table).chairs.length < (r.size || 1) ||
    activeBookings().some((other) => other !== r && other.table === table)
  )
    return;
  r.table = table;
  managerFeedback(
    `Booking moved to T${table + 1}. ${
      tableOpen(table) ? "Clean and ready." : "Move its occupants and clean before arrival."
    }`
  );
  renderBoard();
}

function cleanBooking(id) {
  if (!running) return;
  const r = activeBookings().find((r) => r.id === id);
  if (!r) return;
  if (customers.some((c) => c.table === r.table && stillInside(c))) {
    managerFeedback(
      `T${r.table + 1} is occupied. Select a guest and move their party, or reassign this booking.`
    );
    return;
  }
  dirtyTables = dirtyTables.filter((t) => t !== r.table);
  managerFeedback(`T${r.table + 1} is clean and ready for ${r.who.name}.`);
}

function stopPerformance() {
  if (!running || !liveAct) return;
  const name = liveAct.name;
  liveAct = null;
  managerFeedback(`You ended ${name}'s set early. Live noise removed; no performance tips earned.`);
  renderBoard();
}

// --------------------
// SELECTION AND VISUAL FEEDBACK
// --------------------
function addFloat(customer, text) {
  floatingNotes.push({ x: customer.x, y: customer.y - 57, text, life: 2 });
  floatingNotes = floatingNotes.slice(-8);
}

function drinkStatus(customer) {
  if (customer.state === "drinking" && !customer.repeatPending)
    return `♡ Served · ${customer.drinksServed} drinks`;
  if (customer.state === "walking") return "→ Taking a seat";
  if (!stillInside(customer)) return "Visit finished";
  const ticket = tickets.find((t) => t.id === customer.id);
  const prefix = customer.repeatPending
    ? `Follow-up · ${Math.ceil(remainingVisit(customer))}s left · `
    : "";
  if (ticket?.state === "queued") {
    if (problems.some((p) => p.kind === "machine"))
      return prefix + "Machine stopped · needs attention";
    const missing = stockBlock(ticket);
    if (missing) return prefix + `Waiting for ${missing}`;
  }
  if (ticket?.state === "brewing" && problems.some((p) => p.kind === "machine"))
    return prefix + "Brewing paused · fix machine";
  return (
    prefix +
    (!ticket
      ? "◷ Waiting to order"
      : {
          queued: "◷ Queued",
          brewing: "♨ Brewing",
          ready: "✓ Ready",
          carried: "➜ You are carrying it",
          "staff-carried": "➜ Staff are bringing it"
        }[ticket.state])
  );
}

function openFocus(kind, id = null) {
  if (!running) return;
  closeSceneDrawer();
  const changed = focus.kind !== kind || focus.id !== id;
  focus = { kind, id };
  if (changed) {
    if (kind === "machine" && coffeeServiceStatus().state === "supplies") counterTab = "supplies";
    previewTable = null;
    document.getElementById("sceneActionPanel").scrollTop = 0;
  }
  if (kind === "noise") renderNoiseControls();
  selectedCustomer = kind === "customer" ? id : null;
  if (changed) document.querySelector(".more-actions").open = false;
  document.getElementById("focusControls").dataset.key = "";
  updateCustomerControls();
  if (kind === "waiting") document.getElementById("seatingOptionsToggle").focus();
}

function updateCarryingBanner() {
  const tray = carriedTickets()
    .map((t) => ({ ticket: t, customer: findCustomer(t.id) }))
    .filter((x) => x.customer);
  const banner = document.getElementById("carryingBanner");
  banner.hidden = !tray.length;
  if (!tray.length) return;
  const tables = [...new Set(tray.map((x) => x.customer.table))];
  const html = /* HTML */ `<strong>Your tray · ${tray.length}/${trayCapacity}</strong
    ><span
      >${tray
        .map((x) => `${esc(x.customer.name)}'s ${esc(x.ticket.drink)} → T${x.customer.table + 1}`)
        .join(" · ")}</span
    >
    <div class="table-actions">
      ${tables
        .map(
          (t) =>
            `<button onclick="deliverTrayToTable(${t})" ${managerTask ? "disabled" : ""}>Serve T${
              t + 1
            }</button>`
        )
        .join("")}
    </div>`;
  if (banner.dataset.key !== html) {
    banner.dataset.key = html;
    banner.innerHTML = html;
  }
}

function pickupDrink(id) {
  if (!running) return;
  if (managerTask) {
    managerFeedback("Finish your current task before loading drinks.");
    return;
  }
  if (carriedTickets().length >= trayCapacity) {
    managerFeedback("Your tray is full. Serve a highlighted table first.");
    return;
  }
  const t = tickets.find((t) => t.id === id && t.state === "ready");
  const c = t && findCustomer(id);
  if (!t || !needsDrink(c)) {
    managerFeedback("This drink is no longer waiting at the counter.");
    return;
  }
  t.state = "carried";
  openFocus("customer", id);
  managerFeedback(
    `Added ${c.name}'s ${c.drink} to your tray · ${carriedTickets().length}/${trayCapacity}.`
  );
}

function helpSelectedDrink() {
  const c = findCustomer(selectedCustomer);
  if (!c) return;
  const ticket = tickets.find((t) => t.id === c.id);
  if (ticket?.state === "carried") deliverCoffee(c);
  else pickupDrink(c.id);
}

function renderPartyOrders(customer) {
  const list = document.getElementById("partyOrderList");
  const party = partyOf(customer);
  const html = party
    .map(
      (c) =>
        /* HTML */ `<button
          class="party-order${c.id === selectedCustomer ? " is-selected" : ""}"
          onclick="openFocus('customer', ${c.id})"
        >
          <span>${esc(c.name)} · ${esc(c.drink)}</span><small>${drinkStatus(c)}</small>
        </button>`
    )
    .join("");
  if (list.dataset.key !== html) {
    list.dataset.key = html;
    list.innerHTML = html;
  }
}

function cleanTable(table) {
  if (!running || table < 0 || table >= cafe.tables) return;
  const spill = problems.find((p) => p.kind === "spill" && p.table === table);
  if (spill) {
    openFocus("problem", spill.id);
    return;
  }
  if (managerTask) {
    managerFeedback("Finish your current task before cleaning.");
    return;
  }
  if (customers.some((c) => c.table === table && stillInside(c))) {
    managerFeedback(`T${table + 1} is occupied. Move the party before cleaning.`);
    return;
  }
  dirtyTables = dirtyTables.filter((t) => t !== table);
  managerFeedback(`🧽 T${table + 1} clean and ready`);
  renderBoard();
}

function updateFocusPanel() {
  updateSeatingPreviewTip();
  updateProblemPopover();
  const scenePanel = document.getElementById("sceneActionPanel");
  const activeProblem = focus.kind === "problem" && problems.some((p) => p.id === focus.id);
  scenePanel.hidden =
    !running ||
    !!guestDrag?.active ||
    focus.kind === "none" ||
    focus.kind === "waiting" ||
    activeProblem ||
    (focus.kind === "problem" && coffeeServiceStatus().state !== "supplies");
  scenePanel.dataset.focus = focus.kind;
  document.getElementById("noiseControls").hidden = focus.kind !== "noise" || scenePanel.hidden;
  const container = document.getElementById("focusControls");
  const title = document.getElementById("orderStatus");
  const detail = document.getElementById("serviceHelp");
  const seated = customers.filter(stillInside);
  const planningParty = focus.kind === "waiting" && waitingParties.find((p) => p.id === focus.id);
  const prompt = document.getElementById("seatingPrompt");
  prompt.hidden = !planningParty;
  if (planningParty) {
    document.getElementById("seatingPromptName").textContent =
      `${planningParty.who.name} · ${planningParty.size} guests`;
    document.getElementById("seatingPromptHelp").textContent = availableTables(planningParty.size)
      .length
      ? "Choose a highlighted table."
      : "No table available. Clear a table or cancel.";
  }
  updateBoardView();
  document.getElementById("seatingPlanner").hidden = !planningParty;
  document.querySelector(".attention-panel").classList.toggle("is-planning", !!planningParty);
  document.querySelector(".room-workspace").classList.toggle("is-planning", !!planningParty);
  container.classList.toggle("seating-mode", focus.kind === "waiting");
  const key = JSON.stringify(
    focus.kind === "waiting"
      ? [
          focus,
          !!planningParty,
          seated.map((c) => [c.id, c.table, c.seatIndex, c.type, c.quietFor > 0]),
          dirtyTables,
          reservations.map((r) => [r.id, r.table, r.state]),
          cafe.music,
          cafe.sound,
          quietTable,
          getTrend().noise,
          !!liveAct,
          cafe.tables,
          problems.map((p) => [p.id, p.table])
        ]
      : [
          focus,
          counterTab,
          focus.kind === "community"
            ? [cafe.rep, reputationAtOpening, arrivals]
            : focus.kind === "mission"
              ? missionGoalResults(
                  activeDayMission || getMission(),
                  completedVisits ? Math.round(satisfactionTotal / completedVisits) : 0
                )
              : null,
          seated.map((c) => [
            c.id,
            c.table,
            c.state,
            c.repeatPending,
            c.seatIndex,
            c.type,
            c.quietFor > 0
          ]),
          cafe.music,
          cafe.sound,
          quietTable,
          getTrend().noise,
          dirtyTables,
          tickets.map((t) => [t.id, t.state]),
          waitingParties.map((p) => p.id),
          reservations.map((r) => [r.id, r.table, r.state]),
          requests.map((r) => r.id),
          !!liveAct,
          cafe.tables,
          stock,
          managerTask && [managerTask.id, managerTask.kind],
          deliveries.map((d) => d.id),
          problems.map((p) => [p.id, p.assigned]),
          staff.map((m) => [!!m.assignment, m.rest > 0]),
          dailySpecial && [dailySpecial.active, dailySpecial.remaining, dailySpecial.sold]
        ]
  );
  if (focus.kind === "customer") {
    const c = findCustomer(focus.id);
    title.textContent = c ? `${c.name} · Table ${c.table + 1}` : "Visit finished";
    detail.textContent = c ? `${c.drink} · ${drinkStatus(c)}` : "Select another guest or table.";
    container.hidden = true;
    return;
  }
  container.hidden = false;
  if (container.dataset.key === key) return;
  container.dataset.key = key;
  let html = "";
  if (focus.kind === "none") {
    title.textContent = "Select a guest, table, or request";
    detail.textContent = "Staff handle orders and delivery. You manage the room.";
  }
  if (focus.kind === "mission") {
    const mission = activeDayMission || getMission();
    title.textContent = mission.title;
    detail.textContent = "Today's mission · locked until closing";
    html = liveMissionMarkup(mission);
  }
  if (focus.kind === "community") {
    title.textContent = "Your neighbourhood";
    detail.textContent = "Happy visits bring new faces.";
    html = communityMarkup();
  }
  if (focus.kind === "noise") {
    title.textContent = "Room atmosphere";
    detail.textContent = "";
  }
  if (focus.kind === "machine") {
    title.textContent = "The counter";
    detail.textContent = "";
    html = counterMarkup();
  }
  if (focus.kind === "problem") {
    const problem = problems.find((p) => p.id === focus.id);
    const service = coffeeServiceStatus();
    title.textContent = problem ? problem.title : "Problem resolved";
    detail.textContent = problem
      ? "Handle it yourself, or take a staff member away from service."
      : service.state === "supplies"
        ? service.detail
        : "The café is running a little more smoothly.";
    if (problem)
      detail.textContent = problem.assigned
        ? `${problem.assigned} is handling it.`
        : "Choose an action beside the warning in the room.";
    else if (service.state === "supplies")
      html = `<button onclick="openFocus('machine')">Restock supplies</button>`;
  }
  if (focus.kind === "waiting") {
    const p = waitingParties.find((p) => p.id === focus.id);
    title.textContent = p ? `${p.who.name} · ${p.size} guests` : "Party no longer waiting";
    detail.textContent = p
      ? "Choose who sits next to whom. Green links help; rust links warn of distractions."
      : "Select another group.";
    if (p) {
      document.getElementById("seatingPlannerTitle").textContent =
        `${p.who.name} · ${p.size} ${p.type} guests`;
      document.getElementById("seatingOptions").innerHTML = seatingCards(p);
      html =
        '<p class="muted">Compare the table forecasts beside the room. You can pause while you decide.</p>';
    }
  }
  if (focus.kind === "table") {
    const table = focus.id;
    const guests = seated.filter((c) => c.table === table);
    title.textContent = `Table ${table + 1} · ${guests.length}/${
      tableArtwork(table).chairs.length
    } seats`;
    const booking = activeBookings().find((r) => r.table === table);
    detail.textContent = dirtyTables.includes(table)
      ? "🧽 Needs cleaning"
      : booking
        ? `🔖 Held for ${booking.who.name}`
        : guests.length
          ? "Select a guest for their actions."
          : "Clean and available.";
    html = guests
      .map(
        (c) =>
          `<button onclick="openFocus('customer', ${c.id})">${esc(c.name)} · ${drinkStatus(
            c
          )}</button>`
      )
      .join("");
    if (dirtyTables.includes(table))
      html += `<button onclick="cleanTable(${table})">🧽 Clean table</button>`;
    if (booking)
      html += `<button onclick="openFocus('booking', ${booking.id})">🔖 Manage booking</button>`;
    html += problems
      .filter((p) => p.table === table && p.kind === "spill")
      .map(problemMarkup)
      .join("");
  }
  if (focus.kind === "request") {
    const r = requests.find((r) => r.id === focus.id);
    title.textContent = r ? r.title : "Request handled";
    detail.textContent = r ? r.text : "Select another situation.";
    if (r)
      html = /* HTML */ `<button
          class="yes"
          onclick="resolveRequest(${r.id}, true)"
        >
          ${esc(r.yes)}</button
        ><button onclick="resolveRequest(${r.id}, false)">${esc(r.no)}</button>`;
  }
  if (focus.kind === "booking") {
    const r = reservations.find((r) => r.id === focus.id);
    title.textContent = r
      ? `🔖 ${r.who.name} · ${r.size || 1} guests · T${r.table + 1}`
      : "Booking finished";
    detail.textContent = r ? reservationText(r) : "Select another situation.";
    if (r && activeBookings().includes(r)) html = bookingControls(r);
  }
  if (focus.kind === "live") {
    title.textContent = liveAct ? `🎸 ${liveAct.name}` : "Performance finished";
    detail.textContent = liveAct ? "Adds noise and attracts social guests." : "";
    if (liveAct) html = '<button onclick="stopPerformance()">End set early · no tips</button>';
  }
  container.innerHTML = html;
}

function updateConcerns() {
  const list = document.getElementById("concernList");
  const concerns = customers.filter(customerNeedsAttention);
  const parties = new Set();
  const items = concerns
    .filter((c) => {
      if (parties.has(c.partyId)) return false;
      parties.add(c.partyId);
      return true;
    })
    .slice(0, 3);
  const html =
    items
      .map((c) => {
        const issue =
          c.repeatPending && remainingVisit(c) <= 5
            ? "Follow-up order · checkout soon"
            : c.state === "waiting" && c.timer / c.patience > 0.55
              ? "◔ Low patience"
              : c.type === "social" && !(c.quietFor > 0)
                ? "♫ Loud party"
                : "☹ Low mood";
        return /* HTML */ `<button
          class="attention-item"
          onclick="openFocus('customer', ${c.id})"
        >
          <strong>T${c.table + 1} · ${esc(c.name)}</strong><small>${issue}</small>
        </button>`;
      })
      .join("") || '<p class="muted empty">✓ No urgent concerns</p>';
  if (list.dataset.key !== html) {
    list.dataset.key = html;
    list.innerHTML = html;
  }
  const overview = document.getElementById("roomOverview");
  const room = Array.from({ length: cafe.tables }, (_, t) => {
    const count = customers.filter((c) => c.table === t && stillInside(c)).length;
    return /* HTML */ `<button onclick="openFocus('table', ${t})">
      T${t + 1} · ${count}/${tableArtwork(t).chairs.length}${dirtyTables.includes(t) ? " · 🧽" : ""}
    </button>`;
  }).join("");
  if (overview.dataset.key !== room) {
    overview.dataset.key = room;
    overview.innerHTML = room;
  }
}

// Save completed input transactions and browser lifecycle transitions. The
// microtask runs after inline button handlers, so their final state is captured.
for (const type of ["click", "change", "input", "pointerup", "keyup"]) {
  document.addEventListener(type, () => {
    Promise.resolve().then(() => {
      if (running && shiftStateReady) saveGame();
    });
  });
}
window.addEventListener("pagehide", () => {
  cafeAudio.update({ active: false });
  if (running) saveGame();
});
document.addEventListener("visibilitychange", () => {
  syncCafeAudio();
  if (document.visibilityState === "hidden" && running) saveGame();
});
shiftStateReady = true;
// A saved exhausted run must choose its keepsake before opening again.
showScreen(cafe.lives === 0 ? "gameOver" : "scenario");
