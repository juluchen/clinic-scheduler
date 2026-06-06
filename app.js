'use strict';

// ─── Constants ───────────────────────────────────────────────────────────────
const SESSIONS = ['早診', '午診', '晚診'];
const POSITIONS = ['針', '藥', '櫃', '機動'];
const POSITION_LABELS = { '針': '針（護理站）', '藥': '藥（藥局）', '櫃': '櫃（櫃檯）', '機動': '機動' };
const DAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];
const COLORS = ['#2d6a4f','#40916c','#52b788','#1e6091','#2980b9','#8e44ad','#c0392b','#d35400','#16a085','#7f8c8d'];
const CLEANING_AREAS = ['A', 'B', 'C'];

// ─── State ────────────────────────────────────────────────────────────────────
let state = {
  employees: [],
  availability: {},   // { empId: { 'YYYY-MM-DD': { '早診': true|false, '午診': true|false, '晚診': true|false } } }
  schedule: {},       // { 'YYYY-MM-DD': { '早診': { '針': empId, '藥': empId, '櫃': empId }, ... } }
  cleaning: {},       // { 'YYYY-MM-DD': { A: empId, B: empId, C: empId } }
  year: new Date().getFullYear(),
  month: new Date().getMonth() + 1,
  activeAvailEmp: null,
  activeWeek: 0,
  selectedEmpId: null,
};

// ─── Init ─────────────────────────────────────────────────────────────────────
function load() {
  const saved = localStorage.getItem('clinic_state');
  if (saved) {
    const parsed = JSON.parse(saved);
    Object.assign(state, parsed);
  }
  if (!state.employees.length) seedDefaultEmployees();
}

function save() {
  localStorage.setItem('clinic_state', JSON.stringify({
    employees: state.employees,
    availability: state.availability,
    schedule: state.schedule,
    cleaning: state.cleaning,
    year: state.year,
    month: state.month,
  }));
}

function seedDefaultEmployees() {
  state.employees = [
    { id: 'A', code: 'A', name: '欣庭', roles: ['針'], color: COLORS[0] },
    { id: 'B', code: 'B', name: '曉玫', roles: ['藥'], color: COLORS[3] },
    { id: 'C', code: 'C', name: '祐慈', roles: ['櫃'], color: COLORS[6] },
    { id: 'D', code: 'D', name: '芸婕', roles: ['針','藥','櫃','機動'], color: COLORS[7] },
    { id: 'E', code: 'E', name: '允謙', roles: ['針','藥','櫃','機動'], color: COLORS[4] },
  ];
}

// Migrate old single-role format
function migrateEmployees() {
  state.employees.forEach(e => {
    if (!e.roles) {
      e.roles = e.role === '全' ? ['針','藥','櫃','機動'] : [e.role];
      delete e.role;
    }
  });
}

// Migrate old boolean availability → per-session object
function migrateAvailability() {
  for (const empId in state.availability) {
    for (const ds in state.availability[empId]) {
      const val = state.availability[empId][ds];
      if (typeof val === 'boolean') {
        state.availability[empId][ds] = { '早診': val, '午診': val, '晚診': val };
      }
    }
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function dateStr(y, m, d) {
  return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}

function getWeeksInMonth(year, month) {
  const weeks = [];
  const firstDay = new Date(year, month - 1, 1);
  const lastDay = new Date(year, month, 0);
  let cur = new Date(firstDay);
  // start from Monday of first week
  const dow = cur.getDay();
  if (dow !== 1) cur.setDate(cur.getDate() - ((dow + 6) % 7));

  while (cur <= lastDay) {
    const weekStart = new Date(cur);
    const days = [];
    for (let i = 0; i < 6; i++) { // Mon–Sat only
      const d = new Date(cur);
      d.setDate(d.getDate() + i);
      days.push(d);
    }
    weeks.push({ start: weekStart, days });
    cur.setDate(cur.getDate() + 7);
  }
  return weeks;
}

function isAvailable(empId, dateS, session) {
  return state.availability[empId]?.[dateS]?.[session] === true;
}

function getSessionAvail(empId, dateS, session) {
  return state.availability[empId]?.[dateS]?.[session]; // true | false | undefined
}

function setSessionAvail(empId, dateS, session, val) {
  if (!state.availability[empId]) state.availability[empId] = {};
  if (!state.availability[empId][dateS]) state.availability[empId][dateS] = {};
  if (val === undefined) {
    delete state.availability[empId][dateS][session];
  } else {
    state.availability[empId][dateS][session] = val;
  }
}

function getEmpById(id) {
  return state.employees.find(e => e.id === id);
}

function getScheduleCell(dateS, session, position) {
  return state.schedule[dateS]?.[session]?.[position] || '';
}

function setScheduleCell(dateS, session, position, empId) {
  if (!state.schedule[dateS]) state.schedule[dateS] = {};
  if (!state.schedule[dateS][session]) state.schedule[dateS][session] = {};
  state.schedule[dateS][session][position] = empId;
}

function countShiftsInWeek(empId, days) {
  let count = 0;
  for (const d of days) {
    const ds = dateStr(d.getFullYear(), d.getMonth() + 1, d.getDate());
    for (const s of SESSIONS) {
      for (const p of POSITIONS) {
        if (getScheduleCell(ds, s, p) === empId) count++;
      }
    }
  }
  return count;
}

function countShiftsInMonth(empId) {
  let count = 0;
  const weeks = getWeeksInMonth(state.year, state.month);
  for (const w of weeks) count += countShiftsInWeek(empId, w.days);
  return count;
}

function getWorkedEmployeesOnDay(dateS) {
  const empIds = new Set();
  for (const s of SESSIONS) {
    for (const p of POSITIONS) {
      const id = getScheduleCell(dateS, s, p);
      if (id) empIds.add(id);
    }
  }
  return [...empIds];
}

// ─── Auto Schedule ────────────────────────────────────────────────────────────
function autoScheduleWeek(days) {
  // Track shifts assigned this run for load balancing
  const shiftCount = {};
  state.employees.forEach(e => { shiftCount[e.id] = countShiftsInMonth(e.id); });

  for (const d of days) {
    const ds = dateStr(d.getFullYear(), d.getMonth() + 1, d.getDate());
    if (d.getDay() === 0) continue; // skip Sunday

    for (const session of SESSIONS) {
      const assignedThisSlot = new Set();

      for (const position of POSITIONS) {
        // Find available candidates for this position
        const candidates = state.employees.filter(e => {
          if (!isAvailable(e.id, ds, session)) return false;
          if (assignedThisSlot.has(e.id)) return false;
          if (!(e.roles || []).includes(position)) return false;
          return true;
        });

        if (!candidates.length) {
          // Relax role constraint
          const relaxed = state.employees.filter(e =>
            isAvailable(e.id, ds, session) && !assignedThisSlot.has(e.id)
          );
          relaxed.sort((a, b) => (shiftCount[a.id] || 0) - (shiftCount[b.id] || 0));
          if (relaxed.length) {
            const pick = relaxed[0];
            setScheduleCell(ds, session, position, pick.id);
            assignedThisSlot.add(pick.id);
            shiftCount[pick.id] = (shiftCount[pick.id] || 0) + 1;
          } else {
            setScheduleCell(ds, session, position, '');
          }
        } else {
          candidates.sort((a, b) => (shiftCount[a.id] || 0) - (shiftCount[b.id] || 0));
          const pick = candidates[0];
          setScheduleCell(ds, session, position, pick.id);
          assignedThisSlot.add(pick.id);
          shiftCount[pick.id] = (shiftCount[pick.id] || 0) + 1;
        }
      }
    }

    // Assign cleaning for the day
    assignCleaning(ds);
  }
}

function assignCleaning(dateS) {
  const workers = getWorkedEmployeesOnDay(dateS);
  if (!workers.length) { state.cleaning[dateS] = {}; return; }

  // Count how many times each employee has cleaned area C (toilet)
  const cCount = {};
  state.employees.forEach(e => { cCount[e.id] = 0; });
  for (const ds in state.cleaning) {
    if (ds >= dateStr(state.year, state.month, 1) && ds < dateS) {
      const c = state.cleaning[ds];
      if (c.C) cCount[c.C] = (cCount[c.C] || 0) + 1;
    }
  }

  const shuffled = [...workers].sort(() => Math.random() - 0.5);
  // Assign C to whoever has cleaned it least
  const workersByC = [...workers].sort((a, b) => (cCount[a] || 0) - (cCount[b] || 0));

  const assignment = {};
  if (workers.length >= 3) {
    assignment.C = workersByC[0];
    const remaining = shuffled.filter(id => id !== assignment.C);
    assignment.A = remaining[0];
    assignment.B = remaining[1];
  } else if (workers.length === 2) {
    assignment.C = workersByC[0];
    assignment.A = shuffled.find(id => id !== assignment.C) || shuffled[0];
    assignment.B = '';
  } else {
    assignment.C = workersByC[0];
    assignment.A = '';
    assignment.B = '';
  }

  state.cleaning[dateS] = assignment;
}

// ─── Render: Employee Grid ────────────────────────────────────────────────────
function renderEmployees() {
  const grid = document.getElementById('employeeGrid');
  grid.innerHTML = '';
  state.employees.forEach(e => {
    const card = document.createElement('div');
    card.className = 'employee-card';
    card.style.setProperty('--emp-color', e.color);
    card.innerHTML = `
      <div class="emp-badge" style="background:${e.color}">${e.code}</div>
      <div class="emp-info">
        <strong>${e.name}</strong>
        <span>${(e.roles || []).join('、')}</span>
      </div>
      <div class="emp-actions">
        <button class="btn-secondary" onclick="openEditEmployee('${e.id}')" style="padding:4px 8px;font-size:12px">編輯</button>
        <button class="btn-danger" onclick="deleteEmployee('${e.id}')">刪除</button>
      </div>`;
    grid.appendChild(card);
  });
}

function setRoleCheckboxes(roles) {
  document.querySelectorAll('#roleCheckboxes input[type="checkbox"]').forEach(cb => {
    cb.checked = (roles || []).includes(cb.value);
  });
}

function getSelectedRoles() {
  return [...document.querySelectorAll('#roleCheckboxes input[type="checkbox"]:checked')].map(cb => cb.value);
}

function openAddEmployee() {
  document.getElementById('modalTitle').textContent = '新增員工';
  document.getElementById('empCode').value = '';
  document.getElementById('empName').value = '';
  document.getElementById('editEmpId').value = '';
  setRoleCheckboxes([]);
  renderColorPicker(COLORS[0]);
  document.getElementById('employeeModal').classList.add('open');
}

function openEditEmployee(id) {
  const e = getEmpById(id);
  if (!e) return;
  document.getElementById('modalTitle').textContent = '編輯員工';
  document.getElementById('empCode').value = e.code;
  document.getElementById('empName').value = e.name;
  document.getElementById('editEmpId').value = e.id;
  setRoleCheckboxes(e.roles || []);
  renderColorPicker(e.color);
  document.getElementById('employeeModal').classList.add('open');
}

function renderColorPicker(selected) {
  const cp = document.getElementById('colorPicker');
  cp.innerHTML = '';
  COLORS.forEach(c => {
    const sw = document.createElement('div');
    sw.className = 'color-swatch' + (c === selected ? ' selected' : '');
    sw.style.background = c;
    sw.onclick = () => {
      document.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('selected'));
      sw.classList.add('selected');
    };
    cp.appendChild(sw);
  });
}

function saveEmployee() {
  const code = document.getElementById('empCode').value.trim().toUpperCase();
  const name = document.getElementById('empName').value.trim();
  const roles = getSelectedRoles();
  const editId = document.getElementById('editEmpId').value;
  const color = document.querySelector('.color-swatch.selected')?.style.background || COLORS[0];

  if (!code || !name) { alert('請填寫代碼和姓名'); return; }
  if (!roles.length) { alert('請至少勾選一個職位'); return; }

  if (editId) {
    const e = getEmpById(editId);
    if (e) Object.assign(e, { code, name, roles, color });
  } else {
    const id = code + '_' + Date.now();
    state.employees.push({ id, code, name, roles, color });
  }
  document.getElementById('employeeModal').classList.remove('open');
  save();
  renderEmployees();
  renderAvailEmployeeTabs();
}

function deleteEmployee(id) {
  if (!confirm('確定刪除這位員工？')) return;
  state.employees = state.employees.filter(e => e.id !== id);
  delete state.availability[id];
  save();
  renderEmployees();
  renderAvailEmployeeTabs();
}

// ─── Render: Availability ─────────────────────────────────────────────────────
function renderAvailEmployeeTabs() {
  const container = document.getElementById('availEmpTabs');
  container.innerHTML = '';
  state.employees.forEach(e => {
    const btn = document.createElement('button');
    btn.className = 'avail-emp-btn' + (state.activeAvailEmp === e.id ? ' active' : '');
    btn.style.setProperty('--emp-color', e.color);
    btn.textContent = `${e.code} ${e.name}`;
    btn.onclick = () => {
      state.activeAvailEmp = e.id;
      renderAvailEmployeeTabs();
      renderAvailCalendar();
    };
    container.appendChild(btn);
  });
  if (!state.activeAvailEmp && state.employees.length) {
    state.activeAvailEmp = state.employees[0].id;
    renderAvailEmployeeTabs();
  }
}

function renderAvailCalendar() {
  const container = document.getElementById('availCalendar');
  container.innerHTML = '';
  if (!state.activeAvailEmp) return;

  const empId = state.activeAvailEmp;
  const emp = getEmpById(empId);
  if (!emp) return;

  if (!state.availability[empId]) state.availability[empId] = {};

  // Quick actions header
  const actions = document.createElement('div');
  actions.className = 'avail-actions-bar';
  actions.innerHTML = `
    <span class="avail-emp-title">${emp.name} 的可排班設定</span>
    <div class="avail-quick-btns">
      <span class="avail-quick-label">快速設定：</span>
      <button class="btn-secondary btn-sm" data-sess="all" data-val="true">全部可排</button>
      <button class="btn-secondary btn-sm" data-sess="早診" data-val="true">早診全可</button>
      <button class="btn-secondary btn-sm" data-sess="午診" data-val="true">午診全可</button>
      <button class="btn-secondary btn-sm" data-sess="晚診" data-val="true">晚診全可</button>
      <button class="btn-outline btn-sm" data-sess="all" data-val="false">全部不可排</button>
      <button class="btn-outline btn-sm" data-sess="all" data-val="clear">清除全部</button>
    </div>`;
  container.appendChild(actions);

  const daysInMonth = new Date(state.year, state.month, 0).getDate();

  actions.querySelectorAll('button[data-sess]').forEach(btn => {
    btn.onclick = () => {
      const sess = btn.dataset.sess;
      const val = btn.dataset.val;
      for (let d = 1; d <= daysInMonth; d++) {
        const ds = dateStr(state.year, state.month, d);
        const dow = new Date(state.year, state.month - 1, d).getDay();
        if (dow === 0) continue;
        const targets = sess === 'all' ? SESSIONS : [sess];
        targets.forEach(s => {
          if (val === 'clear') setSessionAvail(empId, ds, s, undefined);
          else setSessionAvail(empId, ds, s, val === 'true');
        });
      }
      save(); renderAvailCalendar();
    };
  });

  // Legend
  const legend = document.createElement('div');
  legend.className = 'avail-legend-row';
  legend.innerHTML = `
    <span class="sess-pill on">可排</span>
    <span class="sess-pill off">不可排</span>
    <span class="sess-pill none">未設定</span>
    <span style="font-size:11px;color:#888;margin-left:4px">（點擊切換）</span>`;
  container.appendChild(legend);

  const grid = document.createElement('div');
  grid.className = 'cal-grid-v2';

  // Day headers
  DAYS_ZH.forEach(d => {
    const cell = document.createElement('div');
    cell.className = 'cal-header-cell';
    cell.textContent = d;
    grid.appendChild(cell);
  });

  // Empty leading cells
  const firstDow = new Date(state.year, state.month - 1, 1).getDay();
  for (let i = 0; i < firstDow; i++) {
    grid.appendChild(document.createElement('div'));
  }

  // Day cells
  for (let d = 1; d <= daysInMonth; d++) {
    const ds = dateStr(state.year, state.month, d);
    const dow = new Date(state.year, state.month - 1, d).getDay();
    const cell = document.createElement('div');
    cell.className = 'cal-day-v2' + (dow === 0 ? ' sunday' : '');

    const dayNum = document.createElement('div');
    dayNum.className = 'day-num';
    dayNum.textContent = d;
    cell.appendChild(dayNum);

    if (dow === 0) {
      const rest = document.createElement('div');
      rest.className = 'day-rest';
      rest.textContent = '休';
      cell.appendChild(rest);
    } else {
      const toggles = document.createElement('div');
      toggles.className = 'sess-toggles';
      SESSIONS.forEach(sess => {
        const label = { '早診': '早', '午診': '午', '晚診': '晚' }[sess];
        const val = getSessionAvail(empId, ds, sess);
        const btn = document.createElement('button');
        btn.className = 'sess-pill' + (val === true ? ' on' : val === false ? ' off' : ' none');
        btn.textContent = label;
        btn.title = `${d}日 ${sess}`;
        btn.onclick = (e) => {
          e.stopPropagation();
          const cur = getSessionAvail(empId, ds, sess);
          setSessionAvail(empId, ds, sess, cur === true ? false : cur === false ? undefined : true);
          save();
          // Re-render only this button
          btn.className = 'sess-pill' + (getSessionAvail(empId, ds, sess) === true ? ' on' : getSessionAvail(empId, ds, sess) === false ? ' off' : ' none');
        };
        toggles.appendChild(btn);
      });
      cell.appendChild(toggles);
    }
    grid.appendChild(cell);
  }
  container.appendChild(grid);
}

// ─── Render: Schedule ─────────────────────────────────────────────────────────
function renderWeekSelector() {
  const sel = document.getElementById('weekSelector');
  const weeks = getWeeksInMonth(state.year, state.month);
  sel.innerHTML = '';
  weeks.forEach((w, i) => {
    const opt = document.createElement('option');
    const s = w.days[0];
    const e = w.days[w.days.length - 1];
    opt.value = i;
    opt.textContent = `第${i+1}週 (${s.getMonth()+1}/${s.getDate()}～${e.getMonth()+1}/${e.getDate()})`;
    sel.appendChild(opt);
  });
  if (state.activeWeek >= weeks.length) state.activeWeek = 0;
  sel.value = state.activeWeek;
  sel.onchange = () => { state.activeWeek = parseInt(sel.value); renderSchedule(); };
}

function renderSchedule() {
  const weeks = getWeeksInMonth(state.year, state.month);
  const week = weeks[state.activeWeek];
  if (!week) return;

  renderWeekSelector();
  document.getElementById('weekSelector').value = state.activeWeek;

  const wrap = document.getElementById('scheduleTable');
  wrap.innerHTML = '';

  const tableWrap = document.createElement('div');
  tableWrap.className = 'schedule-wrap';

  const table = document.createElement('table');
  table.className = 'schedule-table';

  // Header row
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  headerRow.innerHTML = '<th colspan="2">診別</th>';
  week.days.forEach(d => {
    const inMonth = d.getMonth() + 1 === state.month;
    const dow = d.getDay();
    const th = document.createElement('th');
    th.className = 'date-col';
    th.style.opacity = inMonth ? '1' : '0.4';
    th.innerHTML = `${d.getMonth()+1}/${d.getDate()}<br>星期${DAYS_ZH[dow]}`;
    if (dow === 6) th.style.color = '#a5d6a7';
    headerRow.appendChild(th);
  });
  headerRow.innerHTML += '<th class="total-col" style="background:#2d6a4f">本週合計</th>';
  thead.appendChild(headerRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');

  SESSIONS.forEach((session, si) => {
    POSITIONS.forEach((pos, pi) => {
      const tr = document.createElement('tr');
      if (pi === 0) tr.classList.add('session-start');
      if (pi === POSITIONS.length - 1) tr.classList.add('session-end');
      if (pos === '機動') tr.classList.add('pos-機動');

      if (pi === 0) {
        const sessionTd = document.createElement('td');
        sessionTd.className = 'session-label';
        sessionTd.rowSpan = POSITIONS.length;
        sessionTd.textContent = session;
        tr.appendChild(sessionTd);
      }

      const posTd = document.createElement('td');
      posTd.className = 'position-label';
      posTd.textContent = pos;
      tr.appendChild(posTd);

      week.days.forEach(d => {
        const ds = dateStr(d.getFullYear(), d.getMonth() + 1, d.getDate());
        const inMonth = d.getMonth() + 1 === state.month;
        const td = document.createElement('td');

        if (!inMonth || d.getDay() === 0) {
          td.className = 'cell-na';
          td.textContent = 'NA';
        } else {
          const sel = document.createElement('select');
          sel.className = 'emp-select';
          sel.innerHTML = '<option value="">—</option>';
          state.employees.forEach(e => {
            const opt = document.createElement('option');
            opt.value = e.id;
            opt.textContent = `${e.code} ${e.name}`;
            opt.style.background = e.color;
            if (isAvailable(e.id, ds)) opt.style.fontWeight = '600';
            sel.appendChild(opt);
          });
          const current = getScheduleCell(ds, session, pos);
          sel.value = current || '';

          // Color the select based on chosen emp
          const colorSel = () => {
            const e = getEmpById(sel.value);
            sel.style.background = e ? e.color + '33' : 'white';
            sel.style.color = e ? e.color : '#666';
            sel.style.fontWeight = e ? '600' : 'normal';
          };
          colorSel();

          sel.onchange = () => {
            setScheduleCell(ds, session, pos, sel.value);
            colorSel();
            assignCleaning(ds);
            renderCleaningTable(week);
            renderStats();
            save();
          };
          td.appendChild(sel);
        }
        tr.appendChild(td);
      });

      // Weekly totals (only on last position row per session)
      if (pi === POSITIONS.length - 1) {
        // placeholder, rendered after
      }
      tbody.appendChild(tr);
    });
  });

  table.appendChild(tbody);
  tableWrap.appendChild(table);
  wrap.appendChild(tableWrap);

  renderCleaningTable(week);
  renderStats();
}

function renderCleaningTable(week) {
  const container = document.getElementById('cleaningTable');
  container.innerHTML = '';

  const grid = document.createElement('div');
  grid.className = 'cleaning-grid';

  // Header
  const emptyHeader = document.createElement('div');
  emptyHeader.className = 'cleaning-grid-header';
  grid.appendChild(emptyHeader);

  week.days.forEach(d => {
    const inMonth = d.getMonth() + 1 === state.month;
    const div = document.createElement('div');
    div.className = 'cleaning-grid-header';
    div.textContent = inMonth ? `${d.getMonth()+1}/${d.getDate()}` : '';
    grid.appendChild(div);
  });

  CLEANING_AREAS.forEach(area => {
    const label = document.createElement('div');
    label.className = 'cleaning-area-label';
    label.textContent = `${area} 區`;
    grid.appendChild(label);

    week.days.forEach(d => {
      const inMonth = d.getMonth() + 1 === state.month;
      const ds = dateStr(d.getFullYear(), d.getMonth() + 1, d.getDate());
      const cell = document.createElement('div');

      if (!inMonth || d.getDay() === 0) {
        cell.className = 'cleaning-cell na';
        cell.textContent = '—';
      } else {
        cell.className = `cleaning-cell area-${area}`;
        const empId = state.cleaning[ds]?.[area];
        const emp = empId ? getEmpById(empId) : null;
        if (emp) {
          const chip = document.createElement('span');
          chip.className = 'emp-chip';
          chip.style.setProperty('--emp-color', emp.color);
          chip.style.background = emp.color;
          chip.textContent = `${emp.code} ${emp.name}`;
          cell.appendChild(chip);
        } else {
          cell.textContent = '—';
          cell.style.color = '#9ca3af';
          cell.style.fontSize = '12px';
        }
      }
      grid.appendChild(cell);
    });
  });

  container.appendChild(grid);
}

// ─── Render: Stats ────────────────────────────────────────────────────────────
function renderStats() {
  const container = document.getElementById('statsContent');
  container.innerHTML = '';

  const weeks = getWeeksInMonth(state.year, state.month);

  // Per-employee cards
  const cardGrid = document.createElement('div');
  cardGrid.className = 'stats-grid';

  state.employees.forEach(e => {
    const card = document.createElement('div');
    card.className = 'stat-card';
    card.style.setProperty('--emp-color', e.color);
    card.style.borderLeftColor = e.color;

    const total = countShiftsInMonth(e.id);
    card.innerHTML = `<h4>${e.code} ${e.name}</h4>`;

    weeks.forEach((w, i) => {
      const count = countShiftsInWeek(e.id, w.days);
      const row = document.createElement('div');
      row.className = 'stat-row';
      row.innerHTML = `<span>第${i+1}週</span><span class="stat-badge">${count} 診</span>`;
      card.appendChild(row);
    });

    const totalRow = document.createElement('div');
    totalRow.className = 'stat-row';
    totalRow.style.marginTop = '8px';
    totalRow.innerHTML = `<span style="font-weight:700">月合計</span><span class="stat-badge" style="background:${e.color};color:white">${total} 診</span>`;
    card.appendChild(totalRow);
    cardGrid.appendChild(card);
  });
  container.appendChild(cardGrid);

  // Summary table
  const tableWrap = document.createElement('div');
  tableWrap.className = 'stats-table-wrap';
  tableWrap.innerHTML = '<h3>週次明細對照表</h3>';

  const table = document.createElement('table');
  table.className = 'stats-table';

  // Header
  const thead = document.createElement('thead');
  let headerHtml = '<tr><th>員工</th>';
  weeks.forEach((w, i) => {
    const s = w.days[0];
    const e = w.days[w.days.length - 1];
    headerHtml += `<th>第${i+1}週<br><span style="font-size:11px;font-weight:400">${s.getMonth()+1}/${s.getDate()}~${e.getMonth()+1}/${e.getDate()}</span></th>`;
  });
  headerHtml += '<th>月合計</th></tr>';
  thead.innerHTML = headerHtml;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  state.employees.forEach(e => {
    const tr = document.createElement('tr');
    let html = `<td><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${e.color};margin-right:5px"></span>${e.code} ${e.name}</td>`;
    let total = 0;
    weeks.forEach(w => {
      const count = countShiftsInWeek(e.id, w.days);
      total += count;
      html += `<td>${count}</td>`;
    });
    html += `<td class="stats-total">${total}</td>`;
    tr.innerHTML = html;
    tbody.appendChild(tr);
  });

  // Cleaning C count row
  const cleaningRow = document.createElement('tr');
  cleaningRow.style.background = '#fdf4ff';
  let cleaningHtml = '<td style="color:#7c3aed;font-weight:600">🚽 廁所清掃次數</td>';
  const totalCleaningC = {};
  state.employees.forEach(e => { totalCleaningC[e.id] = 0; });

  weeks.forEach(w => {
    const weekC = {};
    state.employees.forEach(e => { weekC[e.id] = 0; });
    w.days.forEach(d => {
      const ds = dateStr(d.getFullYear(), d.getMonth() + 1, d.getDate());
      const cEmp = state.cleaning[ds]?.C;
      if (cEmp) { weekC[cEmp] = (weekC[cEmp] || 0) + 1; totalCleaningC[cEmp] = (totalCleaningC[cEmp] || 0) + 1; }
    });
    // Show per employee
    cleaningHtml += `<td style="font-size:11px;color:#888">-</td>`;
  });
  cleaningHtml += `<td style="font-size:11px;color:#7c3aed">-</td>`;
  cleaningRow.innerHTML = cleaningHtml;
  tbody.appendChild(cleaningRow);

  // Per-employee C cleaning row
  state.employees.forEach(e => {
    const tr = document.createElement('tr');
    tr.style.background = '#fdf4ff';
    let h = `<td style="font-size:12px;color:#7c3aed;padding-left:20px">↳ ${e.code} ${e.name}</td>`;
    let total = 0;
    weeks.forEach(w => {
      let count = 0;
      w.days.forEach(d => {
        const ds = dateStr(d.getFullYear(), d.getMonth() + 1, d.getDate());
        if (state.cleaning[ds]?.C === e.id) count++;
      });
      total += count;
      h += `<td style="color:#7c3aed">${count || 0}</td>`;
    });
    h += `<td style="color:#7c3aed;font-weight:700">${total}</td>`;
    tr.innerHTML = h;
    tbody.appendChild(tr);
  });

  table.appendChild(tbody);
  tableWrap.appendChild(table);
  container.appendChild(tableWrap);
}

// ─── Event Bindings ───────────────────────────────────────────────────────────
function bindEvents() {
  // Tab switching
  document.querySelectorAll('.tab').forEach(tab => {
    tab.onclick = () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
      if (tab.dataset.tab === 'availability') { renderAvailEmployeeTabs(); renderAvailCalendar(); }
      if (tab.dataset.tab === 'schedule') { renderWeekSelector(); renderSchedule(); }
      if (tab.dataset.tab === 'stats') renderStats();
    };
  });

  // Month navigation
  document.getElementById('prevMonth').onclick = () => {
    state.month--;
    if (state.month < 1) { state.month = 12; state.year--; }
    save();
    updateMonthLabel();
    renderAvailCalendar();
    renderWeekSelector();
    renderSchedule();
    renderStats();
  };
  document.getElementById('nextMonth').onclick = () => {
    state.month++;
    if (state.month > 12) { state.month = 1; state.year++; }
    save();
    updateMonthLabel();
    renderAvailCalendar();
    renderWeekSelector();
    renderSchedule();
    renderStats();
  };

  // Employee modal
  document.getElementById('openAddEmployee').onclick = openAddEmployee;
  document.getElementById('saveEmployee').onclick = saveEmployee;
  document.getElementById('cancelEmployee').onclick = () => {
    document.getElementById('employeeModal').classList.remove('open');
  };
  document.getElementById('employeeModal').onclick = (e) => {
    if (e.target === document.getElementById('employeeModal'))
      document.getElementById('employeeModal').classList.remove('open');
  };

  // Auto schedule
  document.getElementById('autoSchedule').onclick = () => {
    const weeks = getWeeksInMonth(state.year, state.month);
    const week = weeks[state.activeWeek];
    if (!week) return;
    if (!confirm(`確定自動排班第 ${state.activeWeek + 1} 週？\n（將覆蓋本週現有排班）`)) return;
    autoScheduleWeek(week.days);
    save();
    renderSchedule();
    renderStats();
  };

  document.getElementById('autoScheduleAll').onclick = () => {
    if (!confirm('確定自動排班整個月份？\n（將覆蓋所有現有排班）')) return;
    const weeks = getWeeksInMonth(state.year, state.month);
    weeks.forEach(w => autoScheduleWeek(w.days));
    save();
    renderSchedule();
    renderStats();
  };
}

function updateMonthLabel() {
  document.getElementById('monthLabel').textContent = `${state.year}年 ${state.month}月`;
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────
window.openEditEmployee = openEditEmployee;
window.deleteEmployee = deleteEmployee;

load();
migrateEmployees();
migrateAvailability();
updateMonthLabel();
renderEmployees();
bindEvents();
