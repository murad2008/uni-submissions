/**
 * Admin panel logic
 * - Password login (stored in sessionStorage for this tab)
 * - Storage stats
 * - Subjects CRUD
 * - Per-subject report + quick filters + ZIP (whole subject / subgroup) + cleanup
 * - Student whitelist CRUD (single + bulk) + delete
 * - Right slide-over drawer: Monitorinq, Tələbələr, Fənlər, Yaddaş, Tarixçə
 */
(() => {
  'use strict';

  const state = {
    password: sessionStorage.getItem('admin_password') || '',
    subjects: [],
    students: [],
    groups: [],
    selectedSubjectId: null,
    report: null,
    drawerOpen: false,
    activeTab: 'monitoring',
    monitoring: null,
    topicSubject: '',
    topicPreview: [],
    filters: { name: '', subjectId: '', group: '', date: '' },
  };

  const $ = (id) => document.getElementById(id);

  // ---------- Elements ----------
  const adminLoginSection = $('adminLoginSection');
  const adminDashboard = $('adminDashboard');
  const adminLoginForm = $('adminLoginForm');
  const adminLoginError = $('adminLoginError');
  const adminLogoutBtn = $('adminLogoutBtn');
  const topicQuickBtn = $('topicQuickBtn');

  const usedStorageText = $('usedStorageText');
  const quotaStorageText = $('quotaStorageText');
  const remainingStorageText = $('remainingStorageText');
  const storagePercentBadge = $('storagePercentBadge');
  const storageProgressBar = $('storageProgressBar');
  const storageNote = $('storageNote');
  const statStudents = $('statStudents');
  const statSubjects = $('statSubjects');
  const statFiles = $('statFiles');

  const addSubjectForm = $('addSubjectForm');
  const newSubjectName = $('newSubjectName');
  const subjectsAdminList = $('subjectsAdminList');
  const subjectsAdminEmpty = $('subjectsAdminEmpty');

  const reportTitle = $('reportTitle');
  const reportSubtitle = $('reportSubtitle');
  const reportSummary = $('reportSummary');
  const reportTableBody = $('reportTableBody');
  const reportActions = $('reportActions');
  const downloadSubjectZipBtn = $('downloadSubjectZipBtn');
  const downloadGroupZipBtn = $('downloadGroupZipBtn');
  const deleteSubjectFilesBtn = $('deleteSubjectFilesBtn');
  const downloadAllZipBtn = $('downloadAllZipBtn');
  const deleteAllFilesBtn = $('deleteAllFilesBtn');

  const filterName = $('filterName');
  const filterSubject = $('filterSubject');
  const filterGroup = $('filterGroup');
  const filterDate = $('filterDate');
  const clearFiltersBtn = $('clearFiltersBtn');

  const addStudentForm = $('addStudentForm');
  const bulkStudentForm = $('bulkStudentForm');
  const bulkStudentsInput = $('bulkStudentsInput');
  const bulkResult = $('bulkResult');
  const studentsTableBody = $('studentsTableBody');
  const studentCountNote = $('studentCountNote');
  const deleteUnstarredBtn = $('deleteUnstarredBtn');

  const drawerHandle = $('drawerHandle');
  const toolsMenu = $('toolsMenu');
  const toolsMenuClose = $('toolsMenuClose');
  const drawerBackdrop = $('drawerBackdrop');
  const adminDrawer = $('adminDrawer');
  const drawerClose = $('drawerClose');
  const drawerTabs = $('drawerTabs');

  // ---------- Utils ----------
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function formatDate(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      return d.toLocaleString('az-AZ', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit'
      });
    } catch {
      return iso;
    }
  }

  function localDateValue(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function toDateTimeLocal(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function showToast(message, type = 'info') {
    const container = $('toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 200ms ease';
      setTimeout(() => el.remove(), 220);
    }, 3000);
  }

  function setLoginError(msg) {
    if (!msg) {
      adminLoginError.classList.add('hidden');
      adminLoginError.textContent = '';
      return;
    }
    adminLoginError.textContent = msg;
    adminLoginError.classList.remove('hidden');
  }

  function setAdminPassword(pw) {
    state.password = pw;
    if (pw) sessionStorage.setItem('admin_password', pw);
    else sessionStorage.removeItem('admin_password');
  }

  function isAuthed() {
    return !!state.password;
  }

  function showDashboard(show) {
    adminLoginSection.classList.toggle('hidden', show);
    adminDashboard.classList.toggle('hidden', !show);
    adminLogoutBtn.classList.toggle('hidden', !show);
    drawerHandle.classList.toggle('hidden', !show);
    topicQuickBtn.classList.toggle('hidden', !show);
    if (!show) {
      closeToolsMenu();
      closeDrawer();
    }
  }

  async function api(path, options = {}) {
    const headers = Object.assign({ 'Accept': 'application/json' }, options.headers || {});
    if (state.password) headers['x-admin-password'] = state.password;
    if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(path, { ...options, headers });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : null;
    if (!res.ok) {
      const msg = (data && data.error) || `Xəta baş verdi (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function downloadProtectedFile(url, fallbackName) {
    // Fetch as blob with admin header, then trigger browser download
    const res = await fetch(url, { headers: { 'x-admin-password': state.password } });
    if (!res.ok) {
      let msg = `Yükləmə alınmadı (${res.status})`;
      try { const d = await res.json(); if (d.error) msg = d.error; } catch (_) {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    const a = document.createElement('a');
    const href = URL.createObjectURL(blob);
    a.href = href;
    const cd = res.headers.get('content-disposition') || '';
    const match = cd.match(/filename="?([^";]+)"?/i);
    a.download = match ? match[1] : (fallbackName || 'download');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch (_) { /* fallback below */ }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('Kopyalama alınmadı.');
  }

  // ---------- Auth ----------
  async function handleLogin(e) {
    e.preventDefault();
    setLoginError('');
    const password = $('adminPassword').value;
    if (!password) {
      setLoginError('Şifrə daxil edin.');
      return;
    }
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Giriş alınmadı.');
      setAdminPassword(password);
      showDashboard(true);
      await refreshAll();
      syncHashView();
      $('adminPassword').value = '';
    } catch (err) {
      setLoginError(err.message);
    }
  }

  function logout() {
    setAdminPassword('');
    state.selectedSubjectId = null;
    state.report = null;
    showDashboard(false);
  }

  // ---------- Stats ----------
  async function loadStats() {
    try {
      const data = await api('/api/admin/stats');
      const usedBytes = Number(data.usedBytes || 0);
      const quotaBytes = Number(data.quotaBytes || 0);
      const remainingBytes = Number(data.remainingBytes || 0);
      const pct = quotaBytes > 0 ? Math.min(100, (usedBytes / quotaBytes) * 100) : 0;
      const fmtSize = (bytes) => {
        const mb = bytes / (1024 * 1024);
        if (mb >= 1024) return (mb / 1024).toFixed(2) + ' GB';
        return mb.toFixed(2) + ' MB';
      };

      usedStorageText.textContent = fmtSize(usedBytes);
      quotaStorageText.textContent = fmtSize(quotaBytes);
      remainingStorageText.textContent = fmtSize(remainingBytes);
      storagePercentBadge.textContent = `${pct.toFixed(1)}%`;
      storageProgressBar.style.width = `${pct}%`;
      storageProgressBar.classList.toggle('warn', pct >= 70 && pct < 90);
      storageProgressBar.classList.toggle('danger', pct >= 90);
      storageNote.textContent = `Son yenilənmə: ${new Date().toLocaleTimeString('az-AZ')}`;

      statStudents.textContent = String(data.totalStudents ?? 0);
      statSubjects.textContent = String(data.totalSubjects ?? 0);
      statFiles.textContent = String(data.totalFiles ?? 0);
    } catch (err) {
      storageNote.textContent = `Statistika yüklənmədi: ${err.message}`;
    }
  }

  // ---------- Groups / select options ----------
  async function loadGroups() {
    try {
      const data = await api('/api/admin/groups');
      const fromApi = data.groups || [];
      const fromStudents = (state.students || []).map((s) => s.group_name).filter(Boolean);
      state.groups = Array.from(new Set([...fromApi, ...fromStudents])).sort((a, b) => a.localeCompare(b, 'az'));
    } catch (_) {
      state.groups = Array.from(new Set((state.students || []).map((s) => s.group_name).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'az'));
    }
    populateGroupSelects();
  }

  function populateGroupSelects() {
    const currentFilter = state.filters.group;
    const currentMon = $('monGroup')?.value || '';
    const options = '<option value="">Bütün qruplar</option>' +
      state.groups.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
    if (filterGroup) {
      filterGroup.innerHTML = options;
      filterGroup.value = state.groups.includes(currentFilter) ? currentFilter : '';
      state.filters.group = filterGroup.value;
    }
    const monGroup = $('monGroup');
    if (monGroup) {
      monGroup.innerHTML = options;
      monGroup.value = state.groups.includes(currentMon) ? currentMon : '';
    }
  }

  function populateSubjectSelects() {
    const options = (subjects, placeholder) =>
      `<option value="">${placeholder}</option>` + subjects.map((s) =>
        `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');

    if (filterSubject) {
      filterSubject.innerHTML = options(state.subjects, 'Seçilən fənn');
      filterSubject.value = state.subjects.some((s) => s.id === state.filters.subjectId) ? state.filters.subjectId : '';
    }
    const monSubject = $('monSubject');
    if (monSubject) {
      const prev = monSubject.value;
      monSubject.innerHTML = options(state.subjects, 'Fənn seçin');
      const target = state.selectedSubjectId || prev;
      monSubject.value = state.subjects.some((s) => s.id === target) ? target : (state.subjects[0]?.id || '');
    }
    const cleanupSubject = $('cleanupSubject');
    if (cleanupSubject) {
      const prev = cleanupSubject.value;
      cleanupSubject.innerHTML = options(state.subjects, 'Fənn seçin');
      cleanupSubject.value = state.subjects.some((s) => s.id === prev) ? prev : (state.subjects[0]?.id || '');
    }
    const topicSubjectSelect = $('topicSubjectSelect');
    if (topicSubjectSelect) {
      const names = state.subjects.map((s) => s.name);
      topicSubjectSelect.innerHTML = names.length
        ? names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('')
        : '<option value="">Hələ fənn yoxdur</option>';
      state.topicSubject = names.includes(state.topicSubject) ? state.topicSubject : (names[0] || '');
      topicSubjectSelect.value = state.topicSubject;
    }
  }

  // ---------- Subjects ----------
  async function loadSubjects() {
    try {
      const data = await api('/api/subjects');
      state.subjects = data.subjects || [];
      renderSubjects();
      populateSubjectSelects();
    } catch (err) {
      subjectsAdminList.innerHTML = '';
      subjectsAdminEmpty.classList.remove('hidden');
      subjectsAdminEmpty.textContent = 'Fənnlər yüklənmədi: ' + err.message;
    }
  }

  function renderSubjects() {
    if (!state.subjects.length) {
      subjectsAdminList.innerHTML = '';
      subjectsAdminEmpty.classList.remove('hidden');
      return;
    }
    subjectsAdminEmpty.classList.add('hidden');
    subjectsAdminList.innerHTML = state.subjects.map((s) => {
      const active = s.id === state.selectedSubjectId ? 'active' : '';
      return `
        <div class="subject-admin-item ${active}" data-subject-id="${escapeHtml(s.id)}">
          <div class="subject-admin-main" data-action="select" data-id="${escapeHtml(s.id)}" title="Statusa bax">
            <div class="subject-admin-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                <path d="M3 7.5C3 6.67157 3.67157 6 4.5 6H9L10.5 8H19.5C20.3284 8 21 8.67157 21 9.5V17.5C21 18.3284 20.3284 19 19.5 19H4.5C3.67157 19 3 18.3284 3 17.5V7.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
              </svg>
            </div>
            <div class="subject-admin-text">
              <span class="subject-admin-name">${escapeHtml(s.name)}</span>
              <span class="subject-admin-meta">${Number(s.file_count || 0)} sənəd · ${formatBytes(s.total_bytes || 0)}${s.is_locked ? ' · <span class="badge bad">Vaxt bitib</span>' : ''}</span>
            </div>
          </div>
          <div class="subject-admin-actions">
            <button class="btn btn-ghost btn-small" type="button" data-action="rename" data-id="${escapeHtml(s.id)}" data-name="${escapeHtml(s.name)}">Adı dəyiş</button>
            <button class="btn btn-danger-soft btn-small" type="button" data-action="delete" data-id="${escapeHtml(s.id)}" data-name="${escapeHtml(s.name)}">Sil</button>
          </div>
        </div>
      `;
    }).join('');
  }

  async function addSubject(e) {
    e.preventDefault();
    const name = newSubjectName.value.trim();
    if (!name) return;
    try {
      await api('/api/admin/subjects', { method: 'POST', body: JSON.stringify({ name }) });
      newSubjectName.value = '';
      showToast('Fənn əlavə edildi.', 'success');
      await loadSubjects();
      await loadStats();
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function renameSubject(id, currentName) {
    const next = prompt('Yeni fənn adı:', currentName);
    if (next === null) return;
    const name = next.trim();
    if (!name || name === currentName) return;
    try {
      await api(`/api/admin/subjects/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ name }),
      });
      showToast('Fənn adı yeniləndi.', 'success');
      await loadSubjects();
      if (state.selectedSubjectId === id) await loadReport(id);
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function deleteSubject(id, name) {
    if (!confirm(`"${name}" fənnini silmək istədiyinizə əminsiniz? Bu fənnə aid bütün fayllar da silinəcək.`)) return;
    try {
      await api(`/api/admin/subjects/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('Fənn silindi.', 'success');
      if (state.selectedSubjectId === id) {
        state.selectedSubjectId = null;
        clearReport();
      }
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ---------- Report + quick filters ----------
  function clearReport() {
    reportTitle.textContent = 'Fənn seçin';
    reportSubtitle.textContent = 'Yuxarıdakı siyahıdan bir fənn seçin. Hər tələbənin yükləmə statusu burada görünəcək.';
    reportSummary.classList.add('hidden');
    reportSummary.innerHTML = '';
    reportActions.classList.add('hidden');
    reportTableBody.innerHTML = '<tr><td colspan="5" class="table-empty">Fənn seçilməyib.</td></tr>';
  }

  async function loadReport(subjectId) {
    state.selectedSubjectId = subjectId;
    renderSubjects(); // update active state
    populateSubjectSelects();
    reportTitle.textContent = 'Yüklənir...';
    reportSubtitle.textContent = '';
    reportSummary.classList.add('hidden');
    reportActions.classList.add('hidden');
    reportTableBody.innerHTML = '<tr><td colspan="5" class="table-empty">Yüklənir...</td></tr>';

    try {
      const data = await api(`/api/admin/subjects/${encodeURIComponent(subjectId)}/report`);
      state.report = data;
      renderReport(data);
    } catch (err) {
      reportTitle.textContent = 'Xəta';
      reportSubtitle.textContent = err.message;
      reportTableBody.innerHTML = `<tr><td colspan="5" class="table-empty">${escapeHtml(err.message)}</td></tr>`;
    }
  }

  function rowMatchesFilters(r) {
    const f = state.filters;
    if (f.name) {
      const q = f.name.trim().toLocaleLowerCase('az-AZ');
      const full = `${r.firstName || ''} ${r.lastName || ''}`.toLocaleLowerCase('az-AZ');
      if (!full.includes(q)) return false;
    }
    if (f.group && (r.groupName || '') !== f.group) return false;
    if (f.date) {
      const dates = [r.uploadedAt, r.word?.updated_at || r.word?.created_at, r.slide?.updated_at || r.slide?.created_at]
        .filter(Boolean)
        .map(localDateValue);
      if (!dates.includes(f.date)) return false;
    }
    return true;
  }

  function renderReport(data) {
    reportTitle.textContent = data.subject.name;
    reportSubtitle.textContent = 'Tələbələrin yükləmə statusu və göndərilmiş fayllar.';

    const totalStudents = data.totalStudents || 0;
    const submitted = data.submittedStudents || 0;
    const totalFiles = data.totalFiles || 0;
    const rows = data.rows || [];
    const visible = rows.filter(rowMatchesFilters);
    const hasFilters = !!(state.filters.name || state.filters.group || state.filters.date);
    reportSummary.innerHTML = `
      <span class="summary-pill"><strong>${submitted}</strong> / ${totalStudents} tələbə yükləyib</span>
      <span class="summary-pill">Cəmi <strong>${totalFiles}</strong> sənəd</span>
      ${hasFilters ? `<span class="summary-pill">Göstərilir: <strong>${visible.length}</strong> / ${rows.length}</span>` : ''}
    `;
    reportSummary.classList.remove('hidden');
    reportActions.classList.remove('hidden');
    downloadGroupZipBtn.textContent = state.filters.group
      ? `Yarımqrup ZIP (${state.filters.group})`
      : 'Yarımqrup ZIP';

    if (!visible.length) {
      reportTableBody.innerHTML = `<tr><td colspan="5" class="table-empty">${rows.length ? 'Filtrə uyğun tələbə tapılmadı.' : 'Hələ tələbə yoxdur. Əvvəlcə ağ siyahıya tələbə əlavə edin.'}</td></tr>`;
      return;
    }

    reportTableBody.innerHTML = visible.map((r, idx) => {
      const chipClass = r.submittedCount === 2 ? 'good' : r.submittedCount === 1 ? 'mid' : 'bad';
      const nameCell = `<strong>${escapeHtml(r.lastName)}</strong> ${escapeHtml(r.firstName)}${r.groupName ? ` <span class="badge info">${escapeHtml(r.groupName)}</span>` : ''}`;
      return `
        <tr>
          <td class="col-num">${idx + 1}</td>
          <td>${nameCell}</td>
          <td><span class="status-chip ${chipClass}">${escapeHtml(r.status)}</span></td>
          <td>${renderFileCell(r.word)}</td>
          <td>${renderFileCell(r.slide)}</td>
        </tr>
      `;
    }).join('');

    reportTableBody.querySelectorAll('[data-file-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.getAttribute('data-file-action');
        const id = btn.getAttribute('data-file-id');
        const name = btn.getAttribute('data-file-name') || 'fayl';
        if (action === 'download') {
          await handleAdminFileDownload(id, name);
        } else if (action === 'delete') {
          await handleAdminFileDelete(id, name);
        }
      });
    });
  }

  function renderFileCell(file) {
    if (!file) return '<span class="muted">—</span>';
    return `
      <div class="file-cell">
        <div class="file-cell-name" title="${escapeHtml(file.original_name)}">${escapeHtml(file.original_name)}</div>
        <div class="file-cell-meta">${formatBytes(file.file_size)} · ${formatDate(file.updated_at || file.created_at)}</div>
        <div class="file-cell-actions">
          <button class="link-btn" type="button" data-file-action="download" data-file-id="${escapeHtml(file.id)}" data-file-name="${escapeHtml(file.original_name)}">Yüklə</button>
          <button class="link-btn danger" type="button" data-file-action="delete" data-file-id="${escapeHtml(file.id)}" data-file-name="${escapeHtml(file.original_name)}">Sil</button>
        </div>
      </div>
    `;
  }

  async function handleAdminFileDownload(id) {
    try {
      const data = await api(`/api/admin/submissions/${encodeURIComponent(id)}/download`);
      window.open(data.url, '_blank', 'noopener');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleAdminFileDelete(id, name) {
    if (!confirm(`"${name}" faylını silmək istədiyinizə əminsiniz?`)) return;
    try {
      await api(`/api/admin/submissions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('Fayl silindi.', 'success');
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
      await loadStats();
      await loadSubjects();
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function downloadSubjectZip() {
    if (!state.selectedSubjectId) return;
    try {
      downloadSubjectZipBtn.disabled = true;
      downloadSubjectZipBtn.textContent = 'Hazırlanır...';
      const subject = state.subjects.find((s) => s.id === state.selectedSubjectId);
      await downloadProtectedFile(
        `/api/admin/subjects/${encodeURIComponent(state.selectedSubjectId)}/download-zip`,
        `${subject?.name || 'fenn'}.zip`
      );
      showToast('ZIP yüklənir.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      downloadSubjectZipBtn.disabled = false;
      downloadSubjectZipBtn.textContent = 'Fənni ZIP yüklə';
    }
  }

  async function downloadGroupZip() {
    if (!state.selectedSubjectId) return;
    const group = state.filters.group;
    if (!group) {
      showToast('Əvvəlcə "Yarımqrup" filtrindən bir qrup seçin.', 'info');
      return;
    }
    try {
      downloadGroupZipBtn.disabled = true;
      downloadGroupZipBtn.textContent = 'Hazırlanır...';
      const subject = state.subjects.find((s) => s.id === state.selectedSubjectId);
      const url = `/api/admin/subjects/${encodeURIComponent(state.selectedSubjectId)}/download-zip?group=${encodeURIComponent(group)}`;
      await downloadProtectedFile(url, `${subject?.name || 'fenn'}_${group}.zip`);
      showToast(`${group} yarımqrupu üçün ZIP yüklənir.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      downloadGroupZipBtn.disabled = false;
      downloadGroupZipBtn.textContent = group ? `Yarımqrup ZIP (${group})` : 'Yarımqrup ZIP';
    }
  }

  async function deleteSubjectFiles() {
    if (!state.selectedSubjectId) return;
    const name = state.report?.subject?.name || 'Bu fənn';
    if (!confirm(`"${name}" fənninin BÜTÜN fayllarını silmək istədiyinizə əminsiniz? Bu əməliyyat geri qaytarılmır.`)) return;
    try {
      const data = await api(`/api/admin/subjects/${encodeURIComponent(state.selectedSubjectId)}/submissions`, { method: 'DELETE' });
      showToast(`${data.deleted || 0} fayl silindi.`, 'success');
      await refreshAll();
      await loadReport(state.selectedSubjectId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function downloadAllZip() {
    try {
      downloadAllZipBtn.disabled = true;
      downloadAllZipBtn.textContent = 'Hazırlanır...';
      await downloadProtectedFile('/api/admin/download-all-zip', 'butun_fennler.zip');
      showToast('ZIP yüklənir.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      downloadAllZipBtn.disabled = false;
      downloadAllZipBtn.textContent = 'Bütün fənləri ZIP yüklə';
    }
  }

  async function deleteAllFiles() {
    if (!confirm('BÜTÜN fənnlərdəki BÜTÜN faylları silmək istədiyinizə əminsiniz?')) return;
    if (!confirm('Bu əməliyyat geri qaytarılmır. Davam edilsin?')) return;
    try {
      const data = await api('/api/admin/submissions', { method: 'DELETE' });
      showToast(`${data.deleted || 0} fayl silindi.`, 'success');
      await refreshAll();
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ---------- Students (whitelist) ----------
  async function loadStudents() {
    studentsTableBody.innerHTML = '<tr><td colspan="7" class="table-empty">Yüklənir...</td></tr>';
    try {
      const data = await api('/api/admin/students');
      state.students = data.students || [];
      renderStudents(state.students);
      renderDrawerStudents();
    } catch (err) {
      studentsTableBody.innerHTML = `<tr><td colspan="7" class="table-empty">${escapeHtml(err.message)}</td></tr>`;
    }
  }

  function renderStudents(students) {
    const starredCount = students.filter((s) => s.is_starred).length;
    studentCountNote.textContent = `${students.length} tələbə · ${starredCount} ulduzlu (qorunur)`;
    if (!students.length) {
      studentsTableBody.innerHTML = '<tr><td colspan="7" class="table-empty">Hələ tələbə əlavə edilməyib.</td></tr>';
      return;
    }
    studentsTableBody.innerHTML = students.map((s, idx) => {
      const isStarred = !!s.is_starred;
      const fullName = `${s.first_name} ${s.last_name}`;
      return `
      <tr>
        <td class="col-num">${idx + 1}</td>
        <td>${escapeHtml(s.first_name)}</td>
        <td>${escapeHtml(s.last_name)}</td>
        <td>${s.group_name ? `<span class="badge info">${escapeHtml(s.group_name)}</span>` : '<span class="muted">—</span>'}</td>
        <td>
          <button class="star-btn ${isStarred ? 'is-starred' : ''}" type="button"
            data-student-star="${escapeHtml(s.id)}"
            data-starred="${isStarred ? '1' : '0'}"
            title="${isStarred ? 'Ulduzu Sil (artıq qorunmayacaq)' : 'Ulduzla (qoru)'}"
            aria-label="${isStarred ? 'Ulduzu Sil' : 'Ulduzla'}">${isStarred ? '★' : '☆'}</button>
        </td>
        <td>${formatDate(s.created_at)}</td>
        <td class="col-actions">
          ${isStarred
            ? '<span class="muted">Qorunur</span>'
            : `<button class="btn btn-danger-soft btn-small" type="button" data-student-delete="${escapeHtml(s.id)}" data-student-name="${escapeHtml(fullName)}">Sil</button>`}
        </td>
      </tr>
    `;
    }).join('');

    studentsTableBody.querySelectorAll('[data-student-star]').forEach((btn) => {
      btn.addEventListener('click', () => toggleStudentStar(btn));
    });

    studentsTableBody.querySelectorAll('[data-student-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        deleteStudent(btn.getAttribute('data-student-delete'), btn.getAttribute('data-student-name'));
      });
    });
  }

  async function toggleStudentStar(btn) {
    await toggleStudentStarById(btn.getAttribute('data-student-star'), btn.getAttribute('data-starred') !== '1');
  }

  async function toggleStudentStarById(id, nextStarred) {
    try {
      await api(`/api/admin/students/${encodeURIComponent(id)}/star`, {
        method: 'PATCH',
        body: JSON.stringify({ starred: nextStarred }),
      });
      showToast(nextStarred ? 'Tələbə ulduzlandı (qorunur).' : 'Ulduz silindi.', 'success');
      await loadStudents();
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function addStudent(e) {
    e.preventDefault();
    const firstName = $('stuFirstName').value.trim();
    const lastName = $('stuLastName').value.trim();
    const fin = $('stuFin').value.trim();
    const groupName = $('stuGroup').value.trim();
    if (!firstName || !lastName || !fin) {
      showToast('Ad, soyad və FİN kodu doldurun.', 'error');
      return;
    }
    try {
      await api('/api/admin/students', {
        method: 'POST',
        body: JSON.stringify({ firstName, lastName, fin, groupName, starred: $('stuStarred').checked }),
      });
      addStudentForm.reset();
      showToast('Tələbə əlavə edildi.', 'success');
      await loadStudents();
      await loadGroups();
      await loadStats();
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function bulkAddStudents(e) {
    e.preventDefault();
    const lines = bulkStudentsInput.value.trim();
    if (!lines) {
      showToast('Siyahı boşdur.', 'error');
      return;
    }
    try {
      const data = await api('/api/admin/students/bulk', {
        method: 'POST',
        body: JSON.stringify({ lines }),
      });
      const parts = [`Əlavə olundu: ${data.added}`, `Keçildi: ${data.skipped}`];
      if (data.errors && data.errors.length) {
        parts.push(`Xəta: ${data.errors.length}`);
      }
      bulkResult.textContent = parts.join(' · ');
      if (data.errors && data.errors.length) {
        const details = data.errors.slice(0, 5).map((x) => `${x.line || 'sətir'} (${x.error})`).join('; ');
        bulkResult.textContent += ` — ${details}${data.errors.length > 5 ? '...' : ''}`;
      }
      showToast(`Toplu əlavə: ${data.added} əlavə, ${data.skipped} keçildi.`, data.added > 0 ? 'success' : 'info');
      if (data.added > 0) {
        bulkStudentsInput.value = '';
        await loadStudents();
        await loadGroups();
        await loadStats();
        if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
        await refreshDrawerData();
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function deleteStudent(id, name) {
    if (!confirm(`"${name}" tələbəsini siyahıdan silmək istədiyinizə əminsiniz? Tələbənin yüklədiyi fayllar da silinəcək.`)) return;
    try {
      await api(`/api/admin/students/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('Tələbə silindi.', 'success');
      await loadStudents();
      await loadGroups();
      await loadStats();
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function deleteUnstarredStudents() {
    if (!confirm('ULDUZLANMAMIŞ bütün tələbələr silinsin? Ulduzlu tələbələr qalacaq. Bu əməliyyat geri qaytarılmır.')) return;
    try {
      const data = await api('/api/admin/students/unstarred', { method: 'DELETE' });
      showToast(`${data.deleted || 0} tələbə silindi; ${data.filesDeleted || 0} fayl təmizləndi.`, 'success');
      await loadStudents();
      await loadGroups();
      await loadStats();
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ---------- Right-edge handle / tools menu / full-page views ----------
  const VALID_TABS = new Set(['monitoring', 'students', 'subjects', 'storage', 'topics', 'audit']);

  function openToolsMenu() {
    toolsMenu.classList.remove('hidden');
    drawerHandle.setAttribute('aria-expanded', 'true');
  }

  function closeToolsMenu() {
    toolsMenu.classList.add('hidden');
    drawerHandle.setAttribute('aria-expanded', 'false');
  }

  function setViewHash(tabName) {
    const url = location.pathname + location.search + '#' + tabName;
    history.replaceState(null, '', url);
  }

  function clearViewHash() {
    history.replaceState(null, '', location.pathname + location.search);
  }

  function syncHashView() {
    if (!isAuthed()) return;
    const tab = location.hash.replace(/^#/, '');
    if (VALID_TABS.has(tab)) {
      closeToolsMenu();
      openDrawer(tab);
    } else if (state.drawerOpen) {
      closeDrawer();
    }
  }

  function openDrawer(tabName) {
    const tab = VALID_TABS.has(tabName) ? tabName : state.activeTab;
    closeToolsMenu();
    setViewHash(tab);
    state.drawerOpen = true;
    drawerBackdrop.classList.remove('hidden');
    adminDrawer.classList.remove('hidden');
    adminDrawer.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => adminDrawer.classList.add('open'));
    document.body.style.overflow = 'hidden';
    activateTab(tab);
    drawerClose.focus();
  }

  function closeDrawer() {
    if (!state.drawerOpen) return;
    state.drawerOpen = false;
    clearViewHash();
    adminDrawer.classList.remove('open');
    adminDrawer.setAttribute('aria-hidden', 'true');
    drawerBackdrop.classList.add('hidden');
    document.body.style.overflow = '';
    setTimeout(() => {
      if (!state.drawerOpen) adminDrawer.classList.add('hidden');
    }, 250);
  }

  function activateTab(tabName) {
    if (!tabName) return;
    state.activeTab = tabName;
    if (state.drawerOpen) setViewHash(tabName);
    drawerTabs.querySelectorAll('.drawer-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    adminDrawer.querySelectorAll('.drawer-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.pane === tabName);
    });
    loadTabData(tabName);
  }

  function loadTabData(tabName) {
    if (tabName === 'monitoring') loadMonitoring();
    else if (tabName === 'students') renderDrawerStudents();
    else if (tabName === 'subjects') renderDrawerSubjects();
    else if (tabName === 'storage') loadStorageStatus();
    else if (tabName === 'topics') loadTopicsTab();
    else if (tabName === 'audit') loadAuditLogs();
  }

  async function refreshDrawerData() {
    if (!state.drawerOpen) return;
    loadTabData(state.activeTab);
  }

  // ---------- Drawer: Monitorinq ----------
  async function loadMonitoring() {
    const monSubject = $('monSubject');
    const monGroup = $('monGroup');
    const list = $('monList');
    const summary = $('monSummary');
    populateSubjectSelects();
    populateGroupSelects();
    if (!state.subjects.length) {
      summary.textContent = '';
      list.innerHTML = '<div class="drawer-item muted-note">Hələ fənn əlavə edilməyib.</div>';
      return;
    }
    const subjectId = monSubject.value || state.selectedSubjectId || state.subjects[0].id;
    const group = monGroup.value || '';
    list.innerHTML = '<div class="drawer-item muted-note">Yüklənir...</div>';
    try {
      const params = new URLSearchParams({ subjectId });
      if (group) params.set('group', group);
      const data = await api(`/api/admin/monitoring?${params}`);
      state.monitoring = data;
      summary.textContent = `${data.uploadedCount} yükləyib · ${data.pendingCount} gözlənilir`;
      if (!data.students.length) {
        list.innerHTML = '<div class="drawer-item muted-note">Bu seçimə uyğun tələbə yoxdur.</div>';
        return;
      }
      list.innerHTML = data.students.map((s) => `
        <div class="drawer-item">
          <div class="mon-row">
            <div class="mon-row-left">
              <span class="mon-dot ${s.uploaded ? 'done' : 'pending'}"></span>
              <span class="drawer-item-title">${escapeHtml(s.lastName)} ${escapeHtml(s.firstName)}</span>
              ${s.groupName ? `<span class="badge info">${escapeHtml(s.groupName)}</span>` : ''}
            </div>
            ${s.uploaded
              ? `<span class="mon-date">${escapeHtml(formatDate(s.uploadedAt))}</span>`
              : '<span class="badge bad">Gözlənilir</span>'}
          </div>
          ${s.uploaded ? `<div class="drawer-item-meta">${[s.word?.originalName, s.slide?.originalName].filter(Boolean).map(escapeHtml).join(' · ')}</div>` : ''}
        </div>
      `).join('');
    } catch (err) {
      state.monitoring = null;
      summary.textContent = '';
      list.innerHTML = `<div class="drawer-item muted-note">${escapeHtml(err.message)}</div>`;
    }
  }

  async function copyPendingNames() {
    const data = state.monitoring;
    if (!data) {
      showToast('Əvvəlcə monitorinq məlumatını yükləyin.', 'info');
      return;
    }
    const pending = (data.students || []).filter((s) => !s.uploaded);
    if (!pending.length) {
      showToast('Yükləməyən tələbə yoxdur.', 'info');
      return;
    }
    const text = pending.map((s) => [s.lastName, s.firstName, s.groupName].filter(Boolean).join(' ')).join('\n');
    try {
      await copyToClipboard(text);
      showToast(`${pending.length} tələbənin adı kopyalandı.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ---------- Drawer: Tələbə CRUD ----------
  function resetDrawerStudentForm() {
    $('drawerStudentForm').reset();
    $('editStudentId').value = '';
    $('drawerStuSubmit').textContent = 'Tələbə əlavə et';
  }

  function startEditStudent(id) {
    const s = (state.students || []).find((x) => x.id === id);
    if (!s) return;
    $('editStudentId').value = s.id;
    $('drawerStuFirst').value = s.first_name || '';
    $('drawerStuLast').value = s.last_name || '';
    $('drawerStuFin').value = '';
    $('drawerStuFin').placeholder = 'Dəyişmək üçün yeni FİN yazın';
    $('drawerStuGroup').value = s.group_name || '';
    $('drawerStuStarred').checked = !!s.is_starred;
    $('drawerStuSubmit').textContent = 'Yenilə';
    $('drawerStuFirst').focus();
  }

  async function submitDrawerStudent(e) {
    e.preventDefault();
    const editId = $('editStudentId').value;
    const payload = {
      firstName: $('drawerStuFirst').value.trim(),
      lastName: $('drawerStuLast').value.trim(),
      fin: $('drawerStuFin').value.trim(),
      groupName: $('drawerStuGroup').value.trim(),
      starred: $('drawerStuStarred').checked,
    };
    if (!payload.firstName || !payload.lastName || (!editId && !payload.fin)) {
      showToast('Ad, soyad və (yeni əlavədə) FİN kod doldurun.', 'error');
      return;
    }
    try {
      if (editId) {
        await api(`/api/admin/students/${encodeURIComponent(editId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('Tələbə yeniləndi.', 'success');
      } else {
        await api('/api/admin/students', { method: 'POST', body: JSON.stringify(payload) });
        showToast('Tələbə əlavə edildi.', 'success');
      }
      resetDrawerStudentForm();
      $('drawerStuFin').placeholder = 'Yeni FİN və ya boş saxla';
      await loadStudents();
      await loadGroups();
      await loadStats();
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function submitDrawerBulk(e) {
    e.preventDefault();
    const lines = $('drawerBulkInput').value.trim();
    if (!lines) {
      showToast('Siyahı boşdur.', 'error');
      return;
    }
    try {
      const data = await api('/api/admin/students/bulk', { method: 'POST', body: JSON.stringify({ lines }) });
      showToast(`Toplu əlavə: ${data.added} əlavə, ${data.skipped} keçildi.`, data.added > 0 ? 'success' : 'info');
      if (data.added > 0) {
        $('drawerBulkInput').value = '';
        await loadStudents();
        await loadGroups();
        await loadStats();
        if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
        await refreshDrawerData();
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderDrawerStudents() {
    const list = $('drawerStudentsList');
    const students = state.students || [];
    if (!students.length) {
      list.innerHTML = '<div class="drawer-item muted-note">Hələ tələbə yoxdur.</div>';
      return;
    }
    list.innerHTML = students.map((s) => `
      <div class="drawer-item" data-student-id="${escapeHtml(s.id)}">
        <div class="drawer-item-head">
          <span class="drawer-item-title">${escapeHtml(s.first_name)} ${escapeHtml(s.last_name)}</span>
          <span>
            ${s.group_name ? `<span class="badge info">${escapeHtml(s.group_name)}</span> ` : ''}
            ${s.is_starred ? '<span class="badge warn">★ Qorunur</span>' : ''}
          </span>
        </div>
        <div class="drawer-item-actions">
          <button class="btn btn-ghost btn-small" type="button" data-drawer-stu-action="edit" data-id="${escapeHtml(s.id)}">Redaktə</button>
          <button class="btn btn-ghost btn-small" type="button" data-drawer-stu-action="star" data-id="${escapeHtml(s.id)}" data-starred="${s.is_starred ? '1' : '0'}">${s.is_starred ? 'Ulduzu sil' : 'Ulduzla'}</button>
          <button class="btn btn-danger-soft btn-small" type="button" data-drawer-stu-action="delete" data-id="${escapeHtml(s.id)}" data-name="${escapeHtml(s.first_name + ' ' + s.last_name)}">Sil</button>
        </div>
      </div>
    `).join('');
  }

  // ---------- Drawer: Fənlər / Deadline / Formatlar ----------
  async function submitDrawerSubject(e) {
    e.preventDefault();
    const name = $('drawerNewSubject').value.trim();
    if (!name) return;
    try {
      await api('/api/admin/subjects', { method: 'POST', body: JSON.stringify({ name }) });
      $('drawerNewSubject').value = '';
      showToast('Fənn əlavə edildi.', 'success');
      await loadSubjects();
      await loadStats();
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderDrawerSubjects() {
    const list = $('drawerSubjectsList');
    const subjects = state.subjects || [];
    if (!subjects.length) {
      list.innerHTML = '<div class="drawer-item muted-note">Hələ fənn yoxdur.</div>';
      return;
    }
    list.innerHTML = subjects.map((s) => `
      <div class="drawer-item" data-subject-settings="${escapeHtml(s.id)}">
        <div class="drawer-item-head">
          <span class="drawer-item-title">${escapeHtml(s.name)}</span>
          ${s.is_locked ? '<span class="badge bad">Vaxt bitib</span>' : (s.deadline_at ? '<span class="badge info">Aktiv</span>' : '')}
        </div>
        <div class="settings-grid">
          <label class="field"><span class="label">Deadline</span>
            <input class="input" type="datetime-local" data-setting="deadline" value="${escapeHtml(toDateTimeLocal(s.deadline_at))}" />
          </label>
          <label class="field"><span class="label">Word formatları</span>
            <input class="input" type="text" data-setting="word" value="${escapeHtml(s.allowed_word_ext || '.doc,.docx,.pdf')}" placeholder=".doc,.docx,.pdf" />
          </label>
          <label class="field"><span class="label">Slayd formatları</span>
            <input class="input" type="text" data-setting="slide" value="${escapeHtml(s.allowed_slide_ext || '.ppt,.pptx,.pdf')}" placeholder=".ppt,.pptx,.pdf" />
          </label>
        </div>
        <div class="drawer-item-actions">
          <button class="btn btn-primary btn-small" type="button" data-subject-action="save" data-id="${escapeHtml(s.id)}">Tənzimləmələri saxla</button>
          <button class="btn btn-ghost btn-small" type="button" data-subject-action="clear-deadline" data-id="${escapeHtml(s.id)}">Deadline-ı sil</button>
          <button class="btn btn-danger-soft btn-small" type="button" data-subject-action="delete" data-id="${escapeHtml(s.id)}" data-name="${escapeHtml(s.name)}">Fənnə sil</button>
        </div>
      </div>
    `).join('');
  }

  async function saveSubjectSettings(id, clearDeadlineOnly = false) {
    const box = $('drawerSubjectsList').querySelector(`[data-subject-settings="${CSS.escape(id)}"]`);
    if (!box) return;
    const rawDeadline = box.querySelector('[data-setting="deadline"]').value;
    const payload = {
      deadlineAt: clearDeadlineOnly ? null : (rawDeadline ? new Date(rawDeadline).toISOString() : null),
    };
    if (!clearDeadlineOnly) {
      payload.allowedWordExt = box.querySelector('[data-setting="word"]').value.trim();
      payload.allowedSlideExt = box.querySelector('[data-setting="slide"]').value.trim();
    }
    try {
      await api(`/api/admin/subjects/${encodeURIComponent(id)}/settings`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      showToast(clearDeadlineOnly ? 'Deadline silindi.' : 'Fənn tənzimləmələri saxlanıldı.', 'success');
      await loadSubjects();
      if (state.selectedSubjectId === id) await loadReport(id);
      await refreshDrawerData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ---------- Drawer: Yaddaş və Sistem Statusu ----------
  async function loadStorageStatus() {
    const box = $('storageStatusBox');
    const breakdown = $('storageSubjectBreakdown');
    box.textContent = 'Yüklənir...';
    try {
      const data = await api('/api/admin/storage-status');
      const used = Number(data.usedBytes || 0);
      const quota = Number(data.quotaBytes || 0);
      const pct = quota > 0 ? Math.min(100, (used / quota) * 100) : 0;
      box.innerHTML = `
        <h4>${formatBytes(used)} / ${formatBytes(quota)}</h4>
        <div class="progress-bar" aria-label="Yaddaş istifadəsi">
          <div class="progress-bar-fill ${pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : ''}" style="width: ${pct}%"></div>
        </div>
        <div class="storage-line"><span>Qalıq yer</span><strong>${formatBytes(data.remainingBytes || 0)}</strong></div>
        <div class="storage-line"><span>Fayl sayı</span><strong>${data.totalFiles || 0}</strong></div>
        <div class="storage-line"><span>Yükləmə dondurulma həddi</span><strong>${formatBytes(data.freezeRemainingBytes || 0)} qalıqda</strong></div>
        <div class="status-flags">
          <span class="badge ${data.r2Ok ? 'good' : 'bad'}">Cloudflare R2: ${data.r2Ok ? 'OK' : 'Xəta'}</span>
          <span class="badge ${data.supabaseOk ? 'good' : 'bad'}">Supabase DB: ${data.supabaseOk ? 'OK' : 'Xəta'}</span>
          ${data.uploadsFrozen ? '<span class="badge warn">Yükləmə dayandırılıb</span>' : ''}
        </div>
        ${data.r2Error ? `<p class="muted-note">${escapeHtml(data.r2Error)}</p>` : ''}
      `;
      const perSubject = data.perSubject || [];
      breakdown.innerHTML = perSubject.length
        ? perSubject.map((s) => `
            <div class="drawer-item">
              <div class="drawer-item-head">
                <span class="drawer-item-title">${escapeHtml(s.name)}</span>
                <strong>${formatBytes(s.total_bytes || 0)}</strong>
              </div>
              <div class="drawer-item-meta">${s.file_count || 0} fayl</div>
            </div>
          `).join('')
        : '<div class="drawer-item muted-note">Fənn yoxdur.</div>';
      populateSubjectSelects();
    } catch (err) {
      box.innerHTML = `<div class="muted-note">${escapeHtml(err.message)}</div>`;
      breakdown.innerHTML = '';
    }
  }

  async function cleanupOldSubject() {
    const id = $('cleanupSubject').value;
    const subject = (state.subjects || []).find((s) => s.id === id);
    if (!id || !subject) {
      showToast('Təmizlənəcək fənn seçin.', 'info');
      return;
    }
    if (!confirm(`"${subject.name}" fənninə aid BÜTÜN fayllar Cloudflare R2 və Supabase bazasından silinsin?`)) return;
    if (!confirm('Bu əməliyyat geri qaytarılmır. Davam edilsin?')) return;
    try {
      const data = await api(`/api/admin/subjects/${encodeURIComponent(id)}/submissions`, { method: 'DELETE' });
      showToast(`${data.deleted || 0} fayl R2 və bazadan silindi.`, 'success');
      await refreshAll();
      if (state.selectedSubjectId === id) await loadReport(id);
      await loadStorageStatus();
      await loadAuditLogs();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ---------- Drawer: Referat mövzuları ----------
  function setTopicParseStatus(msg) {
    $('topicParseStatus').textContent = msg || '';
  }

  async function loadTopicsTab() {
    populateSubjectSelects();
    const subject = $('topicSubjectSelect').value;
    if (!subject) {
      state.topicPreview = [];
      renderTopicPreview();
      $('topicMonitorList').innerHTML = '<div class="drawer-item muted-note">Əvvəlcə fənn əlavə edin.</div>';
      return;
    }
    $('topicMonitorList').innerHTML = '<div class="drawer-item muted-note">Yüklənir...</div>';
    try {
      const data = await api(`/api/admin/topics?subject=${encodeURIComponent(subject)}`);
      state.topicPreview = (data.topics || []).map((t) => ({ ...t }));
      renderTopicPreview();
      renderTopicMonitor(data.topics || []);
    } catch (err) {
      state.topicPreview = [];
      renderTopicPreview();
      $('topicMonitorList').innerHTML = `<div class="drawer-item muted-note">${escapeHtml(err.message)}</div>`;
    }
  }

  function renderTopicPreview() {
    const list = $('topicPreviewList');
    const topics = state.topicPreview || [];
    if (!topics.length) {
      list.innerHTML = '<div class="drawer-item muted-note">Mövzu yoxdur. Fayl oxuyun, mətn yapışdırın və ya "+ Mövzu" ilə əlavə edin.</div>';
      return;
    }
    list.innerHTML = topics.map((t, i) => `
      <div class="drawer-item topic-edit-row">
        <span class="topic-edit-num">#${i + 1}</span>
        <input class="input" type="text" data-topic-index="${i}" value="${escapeHtml(t.topic_title)}" placeholder="Mövzu mətni" />
        <button class="icon-btn" type="button" data-topic-del="${i}" aria-label="Mövzunu sil" title="Sil">×</button>
      </div>
    `).join('');

    list.querySelectorAll('[data-topic-index]').forEach((input) => {
      input.addEventListener('input', () => {
        const idx = Number(input.getAttribute('data-topic-index'));
        if (state.topicPreview[idx]) state.topicPreview[idx].topic_title = input.value;
      });
    });
    list.querySelectorAll('[data-topic-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-topic-del'));
        state.topicPreview.splice(idx, 1);
        renderTopicPreview();
      });
    });
  }

  function applyParsedTopics(data) {
    const topics = data.topics || [];
    if (!topics.length) {
      setTopicParseStatus(data.warning || 'Nömrələnmiş mövzu tapılmadı. Mətni yoxlayın.');
      return;
    }
    state.topicPreview = topics;
    renderTopicPreview();
    const src = data.source === 'docx' ? 'Word faylından' : data.source === 'ocr' ? 'OCR ilə' : 'mətndən';
    setTopicParseStatus(`${topics.length} mövzu ${src} oxundu. Yoxlayın, düzəldin və "Siyahını Yadda Saxla" düyməsinə basın.`);
    showToast(`${topics.length} mövzu tapıldı.`, 'success');
  }

  async function handleTopicFile(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    setTopicParseStatus('Fayl oxunur... (böyük şəkillərdə bir neçə saniyə çəkə bilər)');
    $('topicFileBtnText').textContent = 'Oxunur...';
    try {
      const data = await api('/api/admin/topics/parse', { method: 'POST', body: form });
      applyParsedTopics(data);
      if (data.rawText) $('topicPasteText').value = data.rawText;
    } catch (err) {
      setTopicParseStatus('Xəta: ' + err.message);
      showToast(err.message, 'error');
    } finally {
      $('topicFileBtnText').textContent = '.docx və ya şəkil seç';
      e.target.value = '';
    }
  }

  async function parseTopicsFromText() {
    const text = $('topicPasteText').value.trim();
    if (!text) {
      setTopicParseStatus('Əvvəlcə mövzuları yapışdırın.');
      return;
    }
    setTopicParseStatus('Mətn oxunur...');
    try {
      const data = await api('/api/admin/topics/parse', {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      applyParsedTopics(data);
    } catch (err) {
      setTopicParseStatus('Xəta: ' + err.message);
      showToast(err.message, 'error');
    }
  }

  async function saveTopicList() {
    const subject = $('topicSubjectSelect').value;
    if (!subject) {
      showToast('Fənn seçin.', 'info');
      return;
    }
    const topics = state.topicPreview || [];
    if (!topics.length) {
      showToast('Saxlamaq üçün ən azı bir mövzu olmalıdır.', 'error');
      return;
    }
    if (topics.some((t) => !String(t.topic_title || '').trim())) {
      showToast('Boş mövzu sətirləri var. Doldurun və ya silin.', 'error');
      return;
    }
    try {
      await api('/api/admin/topics', {
        method: 'PUT',
        body: JSON.stringify({
          subject,
          topics: topics.map((t, i) => ({ topic_number: i + 1, topic_title: String(t.topic_title).trim() })),
        }),
      });
      showToast(`${topics.length} mövzu saxlanıldı.`, 'success');
      await loadTopicsTab();
      await loadAuditLogs();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderTopicMonitor(topics) {
    const list = $('topicMonitorList');
    if (!topics.length) {
      list.innerHTML = '<div class="drawer-item muted-note">Bu fənn üçün mövzu yoxdur.</div>';
      return;
    }
    list.innerHTML = topics.map((t) => `
      <div class="drawer-item ${t.selected ? 'topic-monitor-taken' : ''}">
        <div class="drawer-item-head">
          <span class="drawer-item-title">#${Number(t.topic_number)} ${escapeHtml(t.topic_title)}</span>
          ${t.selected ? '<span class="badge good">Seçilib</span>' : '<span class="badge warn">Boşdur</span>'}
        </div>
        ${t.selected ? `
          <div class="drawer-item-meta" style="margin-top: 6px;">
            ${escapeHtml(t.selected_by_name || '')} · FİN: ${escapeHtml(t.selected_by_fin || '')} · ${escapeHtml(formatDate(t.selected_at))}
          </div>
          <div class="drawer-item-actions">
            <button class="btn btn-danger-soft btn-small" type="button" data-topic-reset="${escapeHtml(t.id)}" data-topic-label="#${Number(t.topic_number)}">Seçimi ləğv et (Boşalt)</button>
          </div>
        ` : ''}
      </div>
    `).join('');

    list.querySelectorAll('[data-topic-reset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm(`#${btn.getAttribute('data-topic-label')} mövzunun seçimini ləğv etmək istədiyinizə əminsiniz?`)) return;
        try {
          await api(`/api/admin/topics/${encodeURIComponent(btn.getAttribute('data-topic-reset'))}/reset`, { method: 'POST' });
          showToast('Seçim ləğv edildi, mövzu boşaldı.', 'success');
          await loadTopicsTab();
          await loadAuditLogs();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  // ---------- Drawer: Əməliyyat Tarixçəsi ----------
  async function loadAuditLogs() {
    const list = $('auditList');
    list.innerHTML = '<div class="drawer-item muted-note">Yüklənir...</div>';
    try {
      const data = await api('/api/admin/audit-logs?limit=100');
      const logs = data.logs || [];
      if (!logs.length) {
        list.innerHTML = '<div class="drawer-item muted-note">Hələ əməliyyat qeydi yoxdur.</div>';
        return;
      }
      const labels = {
        upload: 'Yükləndi', replace: 'Əvəzləndi', delete: 'Tələbə sildi',
        admin_delete: 'Admin sildi', cleanup: 'Təmizləndi',
        student_add: 'Tələbə əlavə', student_delete: 'Tələbə silindi',
        student_star: 'Ulduz dəyişdi', subject_settings: 'Fənn tənzimləməsi',
        subject_delete: 'Fənn silindi', topic_select: 'Mövzu seçildi',
        topics_save: 'Mövzu siyahısı saxlanıldı', topic_reset: 'Mövzu seçimi ləğv edildi',
      };
      list.innerHTML = logs.map((l) => `
        <div class="drawer-item audit-item" data-role="${escapeHtml(l.actor_role)}">
          <div class="drawer-item-head">
            <span class="badge ${l.actor_role === 'admin' ? 'warn' : 'good'}">${escapeHtml(labels[l.action] || l.action)}</span>
            <span class="drawer-item-meta">${escapeHtml(formatDate(l.created_at))}</span>
          </div>
          <div class="drawer-item-meta" style="margin-top: 6px;">
            ${escapeHtml(l.actor_name || l.actor_role || '')}
            ${l.subject_name ? ` · ${escapeHtml(l.subject_name)}` : ''}
            ${l.file_name ? ` · ${escapeHtml(l.file_name)}` : ''}
            ${l.details ? ` · ${escapeHtml(l.details)}` : ''}
          </div>
        </div>
      `).join('');
    } catch (err) {
      list.innerHTML = `<div class="drawer-item muted-note">${escapeHtml(err.message)}</div>`;
    }
  }

  // ---------- Wiring ----------
  function bindEvents() {
    $('year').textContent = String(new Date().getFullYear());
    adminLoginForm.addEventListener('submit', handleLogin);
    adminLogoutBtn.addEventListener('click', logout);

    addSubjectForm.addEventListener('submit', addSubject);

    subjectsAdminList.addEventListener('click', (e) => {
      const selectEl = e.target.closest('[data-action="select"]');
      const actionBtn = e.target.closest('[data-action]');
      if (actionBtn && actionBtn.dataset.action === 'rename') {
        renameSubject(actionBtn.dataset.id, actionBtn.dataset.name);
        return;
      }
      if (actionBtn && actionBtn.dataset.action === 'delete') {
        deleteSubject(actionBtn.dataset.id, actionBtn.dataset.name);
        return;
      }
      if (selectEl) {
        loadReport(selectEl.dataset.id);
      }
    });

    downloadSubjectZipBtn.addEventListener('click', downloadSubjectZip);
    downloadGroupZipBtn.addEventListener('click', downloadGroupZip);
    deleteSubjectFilesBtn.addEventListener('click', deleteSubjectFiles);
    downloadAllZipBtn.addEventListener('click', downloadAllZip);
    deleteAllFilesBtn.addEventListener('click', deleteAllFiles);

    filterName.addEventListener('input', () => {
      state.filters.name = filterName.value;
      if (state.report) renderReport(state.report);
    });
    filterSubject.addEventListener('change', () => {
      state.filters.subjectId = filterSubject.value;
      if (state.filters.subjectId) loadReport(state.filters.subjectId);
    });
    filterGroup.addEventListener('change', () => {
      state.filters.group = filterGroup.value;
      if (state.report) renderReport(state.report);
    });
    filterDate.addEventListener('change', () => {
      state.filters.date = filterDate.value;
      if (state.report) renderReport(state.report);
    });
    clearFiltersBtn.addEventListener('click', () => {
      state.filters = { name: '', subjectId: '', group: '', date: '' };
      filterName.value = '';
      filterSubject.value = '';
      filterGroup.value = '';
      filterDate.value = '';
      if (state.report) renderReport(state.report);
    });

    addStudentForm.addEventListener('submit', addStudent);
    bulkStudentForm.addEventListener('submit', bulkAddStudents);
    deleteUnstarredBtn.addEventListener('click', deleteUnstarredStudents);

    // Right-edge handle -> tools menu window -> full-page view
    drawerHandle.addEventListener('click', (e) => {
      e.stopPropagation();
      if (toolsMenu.classList.contains('hidden')) openToolsMenu();
      else closeToolsMenu();
    });
    toolsMenuClose.addEventListener('click', closeToolsMenu);
    toolsMenu.addEventListener('click', (e) => {
      const item = e.target.closest('[data-menu-tab]');
      if (item) openDrawer(item.getAttribute('data-menu-tab'));
    });
    document.addEventListener('click', (e) => {
      if (!toolsMenu.classList.contains('hidden') &&
          !toolsMenu.contains(e.target) &&
          e.target !== drawerHandle &&
          !drawerHandle.contains(e.target)) {
        closeToolsMenu();
      }
    });
    topicQuickBtn.addEventListener('click', () => openDrawer('topics'));
    drawerClose.addEventListener('click', closeDrawer);
    drawerBackdrop.addEventListener('click', closeDrawer);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!toolsMenu.classList.contains('hidden')) closeToolsMenu();
      else if (state.drawerOpen) closeDrawer();
    });
    window.addEventListener('hashchange', syncHashView);
    drawerTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.drawer-tab');
      if (btn) activateTab(btn.dataset.tab);
    });

    $('monSubject').addEventListener('change', loadMonitoring);
    $('monGroup').addEventListener('change', loadMonitoring);
    $('monCopyPendingBtn').addEventListener('click', copyPendingNames);

    $('drawerStudentForm').addEventListener('submit', submitDrawerStudent);
    $('drawerStuReset').addEventListener('click', () => {
      resetDrawerStudentForm();
      $('drawerStuFin').placeholder = 'Yeni FİN və ya boş saxla';
    });
    $('drawerBulkForm').addEventListener('submit', submitDrawerBulk);
    $('drawerStudentsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-drawer-stu-action]');
      if (!btn) return;
      const action = btn.dataset.drawerStuAction;
      const id = btn.dataset.id;
      if (action === 'edit') startEditStudent(id);
      else if (action === 'star') toggleStudentStarById(id, btn.dataset.starred !== '1');
      else if (action === 'delete') {
        const s = (state.students || []).find((x) => x.id === id);
        deleteStudent(id, btn.dataset.name || (s ? `${s.first_name} ${s.last_name}` : 'Tələbə'));
      }
    });

    $('drawerSubjectForm').addEventListener('submit', submitDrawerSubject);
    $('drawerSubjectsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-subject-action]');
      if (!btn) return;
      const action = btn.dataset.subjectAction;
      if (action === 'save') saveSubjectSettings(btn.dataset.id, false);
      else if (action === 'clear-deadline') saveSubjectSettings(btn.dataset.id, true);
      else if (action === 'delete') deleteSubject(btn.dataset.id, btn.dataset.name);
    });

    $('cleanupOldSubjectBtn').addEventListener('click', cleanupOldSubject);
    $('auditRefreshBtn').addEventListener('click', loadAuditLogs);

    // Referat topics
    $('topicSubjectSelect').addEventListener('change', (e) => {
      state.topicSubject = e.target.value;
      loadTopicsTab();
    });
    $('topicFileInput').addEventListener('change', handleTopicFile);
    $('topicParseTextBtn').addEventListener('click', parseTopicsFromText);
    $('topicAddBtn').addEventListener('click', () => {
      state.topicPreview.push({ topic_title: '' });
      renderTopicPreview();
      const inputs = $('topicPreviewList').querySelectorAll('[data-topic-index]');
      inputs[inputs.length - 1]?.focus();
    });
    $('topicSaveBtn').addEventListener('click', saveTopicList);
  }

  async function refreshAll() {
    await Promise.all([loadStats(), loadSubjects(), loadStudents()]);
    await loadGroups();
    // If a subject was selected, refresh its report too
    if (state.selectedSubjectId) {
      const stillExists = state.subjects.some((s) => s.id === state.selectedSubjectId);
      if (stillExists) await loadReport(state.selectedSubjectId);
      else { state.selectedSubjectId = null; clearReport(); }
    }
    await refreshDrawerData();
  }

  async function init() {
    bindEvents();
    if (isAuthed()) {
      try {
        await api('/api/admin/stats');
        showDashboard(true);
        await refreshAll();
        syncHashView();
      } catch (err) {
        setAdminPassword('');
        showDashboard(false);
      }
    } else {
      showDashboard(false);
    }
  }

  init();
})();
