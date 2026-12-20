const ROOT_ID = "g1_peter_dodge_stopworth";
const STORAGE_KEY_EDITS = "peter_dodge_tree_edits_v1";
const STORAGE_KEY_DIRTY = "peter_dodge_tree_dirty_parents_v1";
const STORAGE_KEY_THEME = "peter_dodge_tree_theme_v1";
const STORAGE_KEY_COLLAPSE = "peter_dodge_tree_collapse_v1";
const STORAGE_KEY_GH = "peter_dodge_tree_gh_cfg_v1";

const DEFAULT_AVATAR = "data:image/svg+xml;utf8," + encodeURIComponent(`
  <svg xmlns="http://w3.org" viewBox="0 0 100 100">
    <rect width="100" height="100" fill="#cbd5e1"/>
    <circle cx="50" cy="36" r="18" fill="#64748b"/>
    <path d="M20 90 C20 66, 80 66, 80 90 Z" fill="#64748b"/>
  </svg>
`);

const peopleMap = new Map();
const loadedScripts = new Set();
const dirtyParentIds = new Set();
const pendingImageUploads = new Map(); // path -> base64 content
let activePersonId = ROOT_ID;
let loadedFileCount = 0;

function slugify(name) {
  return (name || "unknown")
    .replace(/\(.*?\)/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "unknown_person";
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getPortraitSrc(person) {
  if (!person || !person.photo) return DEFAULT_AVATAR;
  if (person._previewDataUrl && person.photo === person._pendingPath) {
    return person._previewDataUrl;
  }
  return person.photo;
}

function updateStatus(msg) {
  const pill = document.getElementById("statusPill");
  if (pill) {
    pill.textContent = msg || `${loadedFileCount} file(s) | ${peopleMap.size} people loaded`;
  }
  const dirtyLabel = document.getElementById("dirtyCountLabel");
  if (dirtyLabel) {
    dirtyLabel.textContent = String(dirtyParentIds.size);
  }
}

function upsertPerson(rec, fromLocalEdit = false) {
  if (!rec || !rec.id) return;
  const existing = peopleMap.get(rec.id);
  if (!existing) {
    peopleMap.set(rec.id, { ...rec });
  } else {
    const merged = { ...existing };
    for (const [k, v] of Object.entries(rec)) {
      if (fromLocalEdit || (v !== undefined && v !== null && v !== "")) {
        merged[k] = v;
      }
    }
    peopleMap.set(rec.id, merged);
  }
}

// Global loader hook called by every people/*.js file
window.registerFamilyUnit = function(sourceName, records) {
  if (!Array.isArray(records)) return;
  loadedFileCount++;
  for (const r of records) {
    upsertPerson(r, false);
  }
  applyLocalEdits();
  refreshJumpDropdown();
  renderTree();
  updateStatus();
};

function saveLocalEdits() {
  const allRecords = Array.from(peopleMap.values()).map(p => {
    const clean = { ...p };
    delete clean._previewDataUrl;
    delete clean._pendingPath;
    return clean;
  });
  try {
    localStorage.setItem(STORAGE_KEY_EDITS, JSON.stringify(allRecords));
    localStorage.setItem(STORAGE_KEY_DIRTY, JSON.stringify(Array.from(dirtyParentIds)));
  } catch (e) {
    console.warn("Could not save edits to localStorage:", e);
  }
  updateStatus();
}

function applyLocalEdits() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_EDITS);
    if (raw) {
      const saved = JSON.parse(raw);
      if (Array.isArray(saved)) {
        for (const r of saved) {
          upsertPerson(r, true);
        }
      }
    }
    const dirtyRaw = localStorage.getItem(STORAGE_KEY_DIRTY);
    if (dirtyRaw) {
      const arr = JSON.parse(dirtyRaw);
      if (Array.isArray(arr)) {
        arr.forEach(id => dirtyParentIds.add(id));
      }
    }
  } catch (e) {
    console.warn("Error restoring localStorage edits:", e);
  }
}

function clearBrowserEdits() {
  if (!confirm("Clear all local browser edits and reload fresh from people/ files?")) return;
  localStorage.removeItem(STORAGE_KEY_EDITS);
  localStorage.removeItem(STORAGE_KEY_DIRTY);
  location.reload();
}

function loadScriptFile(srcPath) {
  return new Promise((resolve) => {
    if (loadedScripts.has(srcPath)) {
      resolve(true);
      return;
    }
    loadedScripts.add(srcPath);
    const s = document.createElement("script");
    s.src = srcPath;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.body.appendChild(s);
  });
}

function detectGithubRepo() {
  const host = window.location.hostname;
  const pathParts = window.location.pathname.split("/").filter(Boolean);
  if (host.endsWith(".github.io")) {
    const owner = host.split(".")[0];
    const repo = pathParts.length > 0 ? pathParts[0] : `${owner}.github.io`;
    return { owner, repo };
  }
  return null;
}

async function initTree() {
  applyLocalEdits();

  const gh = detectGithubRepo();
  if (gh) {
    document.getElementById("ghOwner").value = gh.owner;
    document.getElementById("ghRepo").value = gh.repo;
    updateStatus(`Scanning GitHub (${gh.owner}/${gh.repo}/people) ...`);
    try {
      const apiUrl = `https://github.com{gh.owner}/PeterDodgeTree/contents/people`;
      const resp = await fetch(apiUrl);
      if (resp.ok) {
        const items = await resp.json();
        const jsFiles = items.filter(i => i.name && i.name.endsWith(".js"));
        await Promise.all(jsFiles.map(f => loadScriptFile(`people/${encodeURIComponent(f.name)}`)));
      }
    } catch (err) {
      console.warn("GitHub API scan fallback:", err);
    }
  }

  if (!peopleMap.has(ROOT_ID)) {
    await loadScriptFile("people/peter_dodge_of_stopworth.js");
  }

  await autoDiscoverChildrenFiles(activePersonId);

  if (!peopleMap.has(activePersonId) && peopleMap.size > 0) {
    activePersonId = Array.from(peopleMap.keys())[0];
  }

  refreshJumpDropdown();
  renderTree();
  updateStatus();
}

async function autoDiscoverChildrenFiles(personId) {
  const person = peopleMap.get(personId);
  if (!person) return;
  const pSlug = slugify(person.name);
  await loadScriptFile(`people/${pSlug}.js`);

  const kids = getChildrenOf(personId);
  await Promise.all(kids.map(k => loadScriptFile(`people/${slugify(k.name)}.js`)));
}

function getChildrenOf(parentId) {
  const list = [];
  for (const p of peopleMap.values()) {
    if (p.parentId === parentId) {
      list.push(p);
    }
  }
  return list;
}

async function selectPerson(id) {
  if (!peopleMap.has(id)) return;
  activePersonId = id;
  await autoDiscoverChildrenFiles(id);
  refreshJumpDropdown();
  renderTree();
  updateStatus();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetToRoot() {
  if (peopleMap.has(ROOT_ID)) {
    selectPerson(ROOT_ID);
  } else if (peopleMap.size > 0) {
    selectPerson(Array.from(peopleMap.keys())[0]);
  }
}

function jumpToSelected(id) {
  if (id) selectPerson(id);
}

function refreshJumpDropdown() {
  const select = document.getElementById("jumpSelect");
  const filterText = (document.getElementById("filterInput").value || "").trim().toLowerCase();
  const sorted = Array.from(peopleMap.values()).sort((a, b) => {
    const ga = Number(a.gen || 0);
    const gb = Number(b.gen || 0);
    if (ga !== gb) return ga - gb;
    return (a.name || "").localeCompare(b.name || "");
  });

  const currentVal = select.value;
  select.innerHTML = `<option value="">Jump to any loaded person (${sorted.length})...</option>`;
  for (const p of sorted) {
    const label = `[Gen ${p.gen ?? "?"}] ${p.name} (${p.birth || "?"} – ${p.death || "?"})`;
    if (filterText && !label.toLowerCase().includes(filterText)) continue;
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = label;
    if (p.id === activePersonId || p.id === currentVal) opt.selected = true;
    select.appendChild(opt);
  }
}

function buildBreadcrumbs(personId) {
  const trail = [];
  const visited = new Set();
  let curr = peopleMap.get(personId);
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    trail.unshift(curr);
    curr = curr.parentId ? peopleMap.get(curr.parentId) : null;
  }
  return trail;
}

function renderTree() {
  const container = document.getElementById("treeContainer");
  const crumbNav = document.getElementById("breadcrumbs");

  if (peopleMap.size === 0) {
    crumbNav.innerHTML = "";
    container.innerHTML = `
      <div class="empty-kids">
        <h3>No family files loaded yet</h3>
        <p>Place your <code>people/*.js</code> files inside the <code>people/</code> folder or click <strong>📁 Load people/ Folder</strong> above.</p>
      </div>`;
    return;
  }

  const active = peopleMap.get(activePersonId) || Array.from(peopleMap.values())[0];
  activePersonId = active.id;

  const trail = buildBreadcrumbs(active.id);
  crumbNav.innerHTML = trail.map((item, idx) => {
    if (idx === trail.length - 1) {
      return `<span><strong>${escapeHtml(item.name)}</strong> (Gen ${item.gen ?? "?"})</span>`;
    }
    return `<span class="crumb" onclick="selectPerson('${escapeHtml(item.id)}')">${escapeHtml(item.name)}</span><span class="crumb-sep">›</span>`;
  }).join("");

  const parent = active.parentId ? peopleMap.get(active.parentId) : null;
  const children = getChildrenOf(active.id);

  let html = "";

  // Upward parent card with portrait above name
  if (parent) {
    html += `
      <div class="parent-zone">
        <div class="parent-card" onclick="selectPerson('${escapeHtml(parent.id)}')" title="Click to move up to parent">
          <div class="role-label">▲ Parent (Gen ${parent.gen ?? "?"})</div>
          <img class="person-portrait parent-portrait" src="${escapeHtml(getPortraitSrc(parent))}" alt="${escapeHtml(parent.name)}" onerror="this.src='${DEFAULT_AVATAR}'" />
          <div class="p-name">${escapeHtml(parent.name)}</div>
          <div class="p-dates">${escapeHtml(parent.birth || "Unknown")} – ${escapeHtml(parent.death || "Unknown")}</div>
        </div>
        <div class="v-stem"></div>
      </div>`;
  } else {
    html += `
      <div class="parent-zone">
        <button onclick="openPersonModal('addParent')" style="font-size:0.78rem;">▲ + Add Parent Above ${escapeHtml(active.name)}</button>
        <div class="v-stem"></div>
      </div>`;
  }

  // Active focus card with portrait above name
  html += `
    <div class="active-card">
      <div class="active-badges">
        <span class="badge">Generation ${active.gen ?? "?"}</span>
        <span class="badge">${active.sex === "M" ? "Male" : active.sex === "F" ? "Female" : "Unknown"}</span>
        ${active.status ? `<span class="badge">${escapeHtml(active.status)}</span>` : ""}
      </div>
      <img class="person-portrait active-portrait" src="${escapeHtml(getPortraitSrc(active))}" alt="${escapeHtml(active.name)}" onerror="this.src='${DEFAULT_AVATAR}'" />
      <h2>${escapeHtml(active.name)}</h2>
      <div class="active-dates">Birth: <strong>${escapeHtml(active.birth || "Unknown")}</strong> &nbsp;|&nbsp; Death: <strong>${escapeHtml(active.death || "Unknown")}</strong></div>
      ${active.spouse ? `<div class="active-spouse">Spouse(s): ${escapeHtml(active.spouse)}</div>` : ""}
      ${active.note ? `<div class="active-note">${escapeHtml(active.note)}</div>` : ""}
      <div class="active-actions">
        <button onclick="openPersonModal('add')">+ Add Child</button>
        <button onclick="openPersonModal('edit')">✎ Edit Details</button>
        <button onclick="downloadActivePersonJs()">⇩ Save people/${escapeHtml(slugify(active.name))}.js</button>
        <button onclick="openGithubModal()">⬆ Push to GitHub</button>
      </div>
    </div>`;

  // Children section with portraits above names
  html += `<div class="children-connector"><div class="v-stem"></div>`;
  if (children.length > 0) {
    html += `<div class="h-bar"></div>`;
    html += `<div class="children-header">Children of ${escapeHtml(active.name)} (${children.length}) — Click any child to step down</div>`;
    html += `<div class="children-grid">`;
    for (const c of children) {
      const grandkidsCount = getChildrenOf(c.id).length;
      const sexClass = c.sex === "M" ? "sex-M" : c.sex === "F" ? "sex-F" : "";
      html += `
        <div class="child-card ${sexClass}" onclick="selectPerson('${escapeHtml(c.id)}')">
          <div>
            <div class="child-top">
              <span class="c-badge">Gen ${c.gen ?? "?"}</span>
              <span class="c-badge">${c.sex === "M" ? "Son" : c.sex === "F" ? "Daughter" : "Child"}</span>
            </div>
            <img class="person-portrait child-portrait" src="${escapeHtml(getPortraitSrc(c))}" alt="${escapeHtml(c.name)}" onerror="this.src='${DEFAULT_AVATAR}'" />
            <div class="c-name">${escapeHtml(c.name)}</div>
            <div class="c-dates">${escapeHtml(c.birth || "Unknown")} – ${escapeHtml(c.death || "Unknown")}</div>
            ${c.spouse ? `<div class="c-spouse">m. ${escapeHtml(c.spouse)}</div>` : ""}
          </div>
          <div class="c-footer">
            <span>${grandkidsCount > 0 ? `${grandkidsCount} child(ren) loaded` : "View / Add children"}</span>
            <span>▼</span>
          </div>
        </div>`;
    }
    html += `</div>`;
  } else {
    html += `
      <div class="empty-kids">
        <p>No children recorded yet for <strong>${escapeHtml(active.name)}</strong>.</p>
        <button class="btn-green" onclick="openPersonModal('add')">+ Add First Child</button>
      </div>`;
  }
  html += `</div>`;

  container.innerHTML = html;
}

// Handle local file/folder input
function handleFileUpload(event) {
  const files = Array.from(event.target.files || []);
  if (!files.length) return;
  files.forEach(file => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target.result;
      if (file.name.endsWith(".json")) {
        try {
          const arr = JSON.parse(text);
          if (Array.isArray(arr)) {
            loadedFileCount++;
            arr.forEach(r => upsertPerson(r, false));
            refreshJumpDropdown();
            renderTree();
            updateStatus();
          }
        } catch (err) {
          console.error("Invalid JSON file:", file.name, err);
        }
      } else if (file.name.endsWith(".js")) {
        try {
          const fn = new Function("registerFamilyUnit", text);
          fn(window.registerFamilyUnit);
        } catch (err) {
          console.error("Error executing JS file:", file.name, err);
        }
      }
    };
    reader.readAsText(file);
  });
  event.target.value = "";
}

// Photo picker inside Add/Edit Modal
let stagedPhotoBase64 = null;
let stagedPhotoDataUrl = null;

function handlePhotoSelect(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const rawName = document.getElementById("fName").value.trim() || "portrait";
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
  const targetPath = `images/${slugify(rawName)}.${ext}`;

  const reader = new FileReader();
  reader.onload = (e) => {
    stagedPhotoDataUrl = e.target.result;
    stagedPhotoBase64 = stagedPhotoDataUrl.split(",")[1];
    document.getElementById("fPhoto").value = targetPath;
    document.getElementById("fPhotoPreview").src = stagedPhotoDataUrl;
  };
  reader.readAsDataURL(file);
}

function updatePhotoPreview() {
  const val = document.getElementById("fPhoto").value.trim();
  stagedPhotoBase64 = null;
  stagedPhotoDataUrl = null;
  document.getElementById("fPhotoPreview").src = val || DEFAULT_AVATAR;
}

// Add / Edit Person Modal Logic
function openPersonModal(mode) {
  const modal = document.getElementById("personModalBackdrop");
  const title = document.getElementById("personModalTitle");
  const deleteBtn = document.getElementById("deletePersonBtn");
  const active = peopleMap.get(activePersonId);

  stagedPhotoBase64 = null;
  stagedPhotoDataUrl = null;
  document.getElementById("fPhotoFile").value = "";
  document.getElementById("formMode").value = mode;

  if (mode === "edit" && active) {
    title.textContent = `Edit ${active.name}`;
    document.getElementById("formPersonId").value = active.id;
    document.getElementById("fName").value = active.name || "";
    document.getElementById("fPhoto").value = active.photo || "";
    document.getElementById("fPhotoPreview").src = getPortraitSrc(active);
    document.getElementById("fSex").value = active.sex || "M";
    document.getElementById("fGen").value = active.gen ?? 1;
    document.getElementById("fBirth").value = active.birth || "";
    document.getElementById("fDeath").value = active.death || "";
    document.getElementById("fSpouse").value = active.spouse || "";
    document.getElementById("fStatus").value = active.status || "Confirmed";
    document.getElementById("fParentId").value = active.parentId || "";
    document.getElementById("fNote").value = active.note || "";
    deleteBtn.style.display = active.id === ROOT_ID ? "none" : "inline-flex";
  } else if (mode === "addParent" && active) {
    title.textContent = `Add Parent Above ${active.name}`;
    document.getElementById("formPersonId").value = "";
    document.getElementById("fName").value = "";
    document.getElementById("fPhoto").value = "";
    document.getElementById("fPhotoPreview").src = DEFAULT_AVATAR;
    document.getElementById("fSex").value = "M";
    document.getElementById("fGen").value = Number(active.gen || 1) - 1;
    document.getElementById("fBirth").value = "";
    document.getElementById("fDeath").value = "";
    document.getElementById("fSpouse").value = "";
    document.getElementById("fStatus").value = "Confirmed";
    document.getElementById("fParentId").value = "";
    document.getElementById("fNote").value = "";
    deleteBtn.style.display = "none";
  } else {
    title.textContent = active ? `Add Child to ${active.name}` : "Add Person";
    document.getElementById("formPersonId").value = "";
    document.getElementById("fName").value = "";
    document.getElementById("fPhoto").value = "";
    document.getElementById("fPhotoPreview").src = DEFAULT_AVATAR;
    document.getElementById("fSex").value = "M";
    document.getElementById("fGen").value = active ? Number(active.gen || 1) + 1 : 1;
    document.getElementById("fBirth").value = "";
    document.getElementById("fDeath").value = "";
    document.getElementById("fSpouse").value = "";
    document.getElementById("fStatus").value = "Confirmed";
    document.getElementById("fParentId").value = active ? active.id : "";
    document.getElementById("fNote").value = "";
    deleteBtn.style.display = "none";
  }

  modal.classList.add("open");
}

function closePersonModal() {
  document.getElementById("personModalBackdrop").classList.remove("open");
}

function savePersonForm(event) {
  event.preventDefault();
  const mode = document.getElementById("formMode").value;
  const name = document.getElementById("fName").value.trim();
  if (!name) return;

  const photo = document.getElementById("fPhoto").value.trim();
  const gen = Number(document.getElementById("fGen").value || 1);
  const sex = document.getElementById("fSex").value;
  const birth = document.getElementById("fBirth").value.trim() || "Unknown";
  const death = document.getElementById("fDeath").value.trim() || "Unknown";
  const spouse = document.getElementById("fSpouse").value.trim();
  const status = document.getElementById("fStatus").value;
  const parentId = document.getElementById("fParentId").value.trim();
  const note = document.getElementById("fNote").value.trim();

  let id = document.getElementById("formPersonId").value;
  if (!id) {
    const base = `g${gen}_${slugify(name)}`;
    id = base;
    let counter = 2;
    while (peopleMap.has(id)) {
      id = `${base}_${counter++}`;
    }
  }

  const record = { id, name, sex, birth, death, gen, parentId, spouse, status, note, photo };

  if (stagedPhotoBase64 && photo) {
    pendingImageUploads.set(photo, stagedPhotoBase64);
    record._previewDataUrl = stagedPhotoDataUrl;
    record._pendingPath = photo;
  }

  peopleMap.set(id, record);

  if (mode === "addParent" && activePersonId && peopleMap.has(activePersonId)) {
    const child = peopleMap.get(activePersonId);
    child.parentId = id;
    peopleMap.set(child.id, child);
    dirtyParentIds.add(id);
    dirtyParentIds.add(child.id);
    activePersonId = id;
  } else if (mode === "edit") {
    dirtyParentIds.add(id);
    if (parentId) dirtyParentIds.add(parentId);
  } else {
    if (parentId) dirtyParentIds.add(parentId);
    dirtyParentIds.add(id);
  }

  saveLocalEdits();
  refreshJumpDropdown();
  renderTree();
  closePersonModal();
}

function deleteActivePerson() {
  const active = peopleMap.get(activePersonId);
  if (!active || active.id === ROOT_ID) return;
  if (!confirm(`Delete ${active.name} from your browser view?`)) return;
  const fallbackId = active.parentId && peopleMap.has(active.parentId) ? active.parentId : ROOT_ID;
  if (active.parentId) dirtyParentIds.add(active.parentId);
  peopleMap.delete(active.id);
  dirtyParentIds.delete(active.id);
  activePersonId = fallbackId;
  saveLocalEdits();
  refreshJumpDropdown();
  renderTree();
  closePersonModal();
}

// Export Functions
function openExportModal() {
  document.getElementById("exportModalBackdrop").classList.add("open");
}

function closeExportModal() {
  document.getElementById("exportModalBackdrop").classList.remove("open");
}

function stripTransientFields(p) {
  const clean = { ...p };
  delete clean._previewDataUrl;
  delete clean._pendingPath;
  return clean;
}

function buildFamilyUnitPayload(personId) {
  const person = peopleMap.get(personId);
  if (!person) return null;
  const kids = getChildrenOf(personId);
  const fname = `${slugify(person.name)}.js`;
  const records = [stripTransientFields(person), ...kids.map(stripTransientFields)];
  const content = `registerFamilyUnit("${fname}", ${JSON.stringify(records, null, 2)});\n`;
  return { fname, content, person, kids };
}

function triggerDownload(filename, textContent) {
  const blob = new Blob([textContent], { type: "application/javascript;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function downloadActivePersonJs() {
  const unit = buildFamilyUnitPayload(activePersonId);
  if (!unit) return;
  triggerDownload(unit.fname, unit.content);
}

function downloadFullBackupJson() {
  const all = Array.from(peopleMap.values()).map(stripTransientFields);
  triggerDownload("peter_dodge_tree_backup.json", JSON.stringify(all, null, 2));
}

// GitHub Direct Commit Functions
function loadGithubConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_GH);
    if (!raw) return;
    const cfg = JSON.parse(raw);
    if (cfg.owner) document.getElementById("ghOwner").value = cfg.owner;
    if (cfg.repo) document.getElementById("ghRepo").value = cfg.repo;
    if (cfg.branch) document.getElementById("ghBranch").value = cfg.branch;
    if (cfg.folder) document.getElementById("ghFolder").value = cfg.folder;
    if (cfg.token) document.getElementById("ghToken").value = cfg.token;
  } catch (e) {}
}

function saveGithubConfig() {
  const remember = document.getElementById("ghRememberToken").checked;
  const cfg = {
    owner: document.getElementById("ghOwner").value.trim(),
    repo: document.getElementById("ghRepo").value.trim(),
    branch: document.getElementById("ghBranch").value.trim() || "main",
    folder: document.getElementById("ghFolder").value.trim() || "people",
    token: remember ? document.getElementById("ghToken").value.trim() : ""
  };
  localStorage.setItem(STORAGE_KEY_GH, JSON.stringify(cfg));
  return cfg;
}

function forgetGithubToken() {
  document.getElementById("ghToken").value = "";
  localStorage.removeItem(STORAGE_KEY_GH);
  appendGhLog("Saved GitHub token cleared from browser.");
}

function openGithubModal() {
  loadGithubConfig();
  const active = peopleMap.get(activePersonId);
  const activeBtn = document.getElementById("ghPushActiveBtn");
  if (active && activeBtn) {
    activeBtn.textContent = `⬆ Push Active Person File (people/${slugify(active.name)}.js)`;
  }
  document.getElementById("dirtyCountLabel").textContent = String(dirtyParentIds.size);
  document.getElementById("githubModalBackdrop").classList.add("open");
}

function closeGithubModal() {
  document.getElementById("githubModalBackdrop").classList.remove("open");
}

function appendGhLog(msg) {
  const box = document.getElementById("ghLog");
  box.classList.add("visible");
  box.textContent += msg + "\n";
  box.scrollTop = box.scrollHeight;
}

function clearGhLog() {
  const box = document.getElementById("ghLog");
  box.textContent = "";
  box.classList.remove("visible");
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function commitBase64ToRepoPath(cfg, repoPath, base64Content, commitMessage) {
  const cleanPath = repoPath.replace(/^\/+/, "");
  const apiUrl = `https://github.com{encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${cleanPath}`;

  const headers = {
    "Authorization": `Bearer ${cfg.token}`,
    "Accept": "application/vnd.github+json",
    "Content-Type": "application/json"
  };

  let existingSha = null;
  const getResp = await fetch(`${apiUrl}?ref=${encodeURIComponent(cfg.branch)}`, { headers });
  if (getResp.ok) {
    const existingData = await getResp.json();
    existingSha = existingData.sha || null;
  } else if (getResp.status !== 404) {
    const errBody = await getResp.text();
    throw new Error(`HTTP ${getResp.status} checking ${cleanPath}: ${errBody}`);
  }

  const body = {
    message: commitMessage,
    content: base64Content,
    branch: cfg.branch
  };
  if (existingSha) body.sha = existingSha;

  const putResp = await fetch(apiUrl, {
    method: "PUT",
    headers,
    body: JSON.stringify(body)
  });

  if (!putResp.ok) {
    const errBody = await putResp.text();
    throw new Error(`HTTP ${putResp.status} uploading ${cleanPath}: ${errBody}`);
  }

  return await putResp.json();
}

async function commitFileToGithub(cfg, filename, fileContent, commitMessage) {
  const cleanFolder = cfg.folder.replace(/^\/+|\/+$/g, "");
  const filePath = cleanFolder ? `${cleanFolder}/${filename}` : filename;
  return commitBase64ToRepoPath(cfg, filePath, utf8ToBase64(fileContent), commitMessage);
}

async function uploadPendingPhotosForUnit(cfg, unit) {
  const members = [unit.person, ...unit.kids];
  for (const m of members) {
    if (m.photo && pendingImageUploads.has(m.photo)) {
      appendGhLog(`• Uploading portrait ${m.photo}...`);
      await commitBase64ToRepoPath(
        cfg,
        m.photo,
        pendingImageUploads.get(m.photo),
        `Upload portrait for ${m.name}`
      );
      pendingImageUploads.delete(m.photo);
      appendGhLog(`  ✅ Saved ${m.photo}`);
    }
  }
}

async function pushActiveToGithub() {
  clearGhLog();
  const cfg = saveGithubConfig();
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    appendGhLog("❌ Please fill in GitHub Username, Repository Name, and Personal Access Token.");
    return;
  }

  const unit = buildFamilyUnitPayload(activePersonId);
  if (!unit) return;

  appendGhLog(`Uploading ${cfg.folder}/${unit.fname} to ${cfg.owner}/${cfg.repo} (${cfg.branch})...`);
  try {
    await uploadPendingPhotosForUnit(cfg, unit);
    await commitFileToGithub(
      cfg,
      unit.fname,
      unit.content,
      `Update family unit: ${unit.person.name} (${unit.fname})`
    );
    dirtyParentIds.delete(activePersonId);
    saveLocalEdits();
    appendGhLog(`✅ Committed ${cfg.folder}/${unit.fname} successfully!`);
    appendGhLog(`Note: GitHub Pages usually rebuilds within ~30 seconds.`);
  } catch (err) {
    appendGhLog(`❌ Failed: ${err.message}`);
  }
}

async function pushAllModifiedToGithub() {
  clearGhLog();
  const cfg = saveGithubConfig();
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    appendGhLog("❌ Please fill in GitHub Username, Repository Name, and Personal Access Token.");
    return;
  }

  const idsToPush = Array.from(dirtyParentIds).filter(id => peopleMap.has(id));
  if (idsToPush.length === 0) {
    appendGhLog("No unsaved browser edits queued. Use 'Push Active Person File' to push the current card.");
    return;
  }

  appendGhLog(`Pushing ${idsToPush.length} modified family-unit file(s)...`);
  let successCount = 0;

  for (const pid of idsToPush) {
    const unit = buildFamilyUnitPayload(pid);
    if (!unit) continue;
    try {
      await uploadPendingPhotosForUnit(cfg, unit);
      appendGhLog(`• Committing ${cfg.folder}/${unit.fname}...`);
      await commitFileToGithub(
        cfg,
        unit.fname,
        unit.content,
        `Update family unit: ${unit.person.name} (${unit.fname})`
      );
      dirtyParentIds.delete(pid);
      successCount++;
      appendGhLog(`  ✅ Saved ${unit.fname}`);
    } catch (err) {
      appendGhLog(`  ❌ Error on ${unit.fname}: ${err.message}`);
    }
  }

  saveLocalEdits();
  appendGhLog(`\nDone! ${successCount}/${idsToPush.length} file(s) committed to GitHub.`);
}

// Theme & Header Collapse Persistence
function toggleTheme() {
  const isDark = document.body.classList.toggle("dark");
  document.getElementById("themeBtn").textContent = isDark ? "☀️ Light Mode" : "🌙 Dark Mode";
  localStorage.setItem(STORAGE_KEY_THEME, isDark ? "dark" : "light");
}

function toggleHeader() {
  const collapsed = document.body.classList.toggle("header-collapsed");
  document.getElementById("collapseBtn").textContent = collapsed ? "▼ Expand" : "▲ Collapse";
  localStorage.setItem(STORAGE_KEY_COLLAPSE, collapsed ? "1" : "0");
}

(function restoreUiPrefs() {
  if (localStorage.getItem(STORAGE_KEY_THEME) === "dark") {
    document.body.classList.add("dark");
    document.getElementById("themeBtn").textContent = "☀️ Light Mode";
  }
  if (localStorage.getItem(STORAGE_KEY_COLLAPSE) === "1") {
    document.body.classList.add("header-collapsed");
    document.getElementById("collapseBtn").textContent = "▼ Expand";
  }
})();

initTree();
