/**
 * Admin panel logic
 * - Password login (stored in sessionStorage for this tab)
 * - Storage stats
 * - Subjects CRUD
 * - Per-subject report + ZIP + cleanup
 * - Student whitelist (single + bulk) + delete
 */
(() => {
  'use strict';

  const state = {
    password: sessionStorage.getItem('admin_password') || '',
    subjects: [],
    selectedSubjectId: null,
    report: null,
  };

  // ---------- Elements ----------
  const adminLoginSection = document.getElementById('adminLoginSection');
  const adminDashboard = document.getElementById('adminDashboard');
  const adminLoginForm = document.getElementById('adminLoginForm');
  const adminLoginError = document.getElementById('adminLoginError');
  const adminLogoutBtn = document.getElementById('adminLogoutBtn');

  const usedStorageText = document.getElementById('usedStorageText');
  const quotaStorageText = document.getElementById('quotaStorageText');
  const remainingStorageText = document.getElementById('remainingStorageText');
  const storagePercentBadge = document.getElementById('storagePercentBadge');
  const storageProgressBar = document.getElementById('storageProgressBar');
  const storageNote = document.getElementById('storageNote');
  const statStudents = document.getElementById('statStudents');
  const statSubjects = document.getElementById('statSubjects');
  const statFiles = document.getElementById('statFiles');

  const addSubjectForm = document.getElementById('addSubjectForm');
  const newSubjectName = document.getElementById('newSubjectName');
  const subjectsAdminList = document.getElementById('subjectsAdminList');
  const subjectsAdminEmpty = document.getElementById('subjectsAdminEmpty');

  const reportTitle = document.getElementById('reportTitle');
  const reportSubtitle = document.getElementById('reportSubtitle');
  const reportSummary = document.getElementById('reportSummary');
  const reportTableBody = document.getElementById('reportTableBody');
  const reportActions = document.getElementById('reportActions');
  const downloadSubjectZipBtn = document.getElementById('downloadSubjectZipBtn');
  const deleteSubjectFilesBtn = document.getElementById('deleteSubjectFilesBtn');
  const downloadAllZipBtn = document.getElementById('downloadAllZipBtn');
  const deleteAllFilesBtn = document.getElementById('deleteAllFilesBtn');

  const addStudentForm = document.getElementById('addStudentForm');
  const bulkStudentForm = document.getElementById('bulkStudentForm');
  const bulkStudentsInput = document.getElementById('bulkStudentsInput');
  const bulkResult = document.getElementById('bulkResult');
  const studentsTableBody = document.getElementById('studentsTableBody');
  const studentCountNote = document.getElementById('studentCountNote');
  const deleteUnstarredBtn = document.getElementById('deleteUnstarredBtn');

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
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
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

  function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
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
    // try to read filename from content-disposition
    const cd = res.headers.get('content-disposition') || '';
    const match = cd.match(/filename="?([^";]+)"?/i);
    a.download = match ? match[1] : (fallbackName || 'download');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  // ---------- Auth ----------
  async function handleLogin(e) {
    e.preventDefault();
    setLoginError('');
    const password = document.getElementById('adminPassword').value;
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
      document.getElementById('adminPassword').value = '';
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

  // ---------- Subjects ----------
  async function loadSubjects() {
    try {
      const data = await api('/api/subjects');
      state.subjects = data.subjects || [];
      renderSubjects();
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
              <span class="subject-admin-meta">${Number(s.file_count || 0)} sənəd · ${formatBytes(s.total_bytes || 0)}</span>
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

  // ---------- Report ----------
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

  function renderReport(data) {
    reportTitle.textContent = data.subject.name;
    reportSubtitle.textContent = 'Tələbələrin yükləmə statusu və göndərilmiş fayllar.';

    const totalStudents = data.totalStudents || 0;
    const submitted = data.submittedStudents || 0;
    const totalFiles = data.totalFiles || 0;
    reportSummary.innerHTML = `
      <span class="summary-pill"><strong>${submitted}</strong> / ${totalStudents} tələbə yükləyib</span>
      <span class="summary-pill">Cəmi <strong>${totalFiles}</strong> sənəd</span>
    `;
    reportSummary.classList.remove('hidden');
    reportActions.classList.remove('hidden');

    if (!data.rows || data.rows.length === 0) {
      reportTableBody.innerHTML = '<tr><td colspan="5" class="table-empty">Hələ tələbə yoxdur. Əvvəlcə ağ siyahıya tələbə əlavə edin.</td></tr>';
      return;
    }

    reportTableBody.innerHTML = data.rows.map((r, idx) => {
      const chipClass = r.submittedCount === 2 ? 'good' : r.submittedCount === 1 ? 'mid' : 'bad';
      return `
        <tr>
          <td class="col-num">${idx + 1}</td>
          <td><strong>${escapeHtml(r.lastName)}</strong> ${escapeHtml(r.firstName)}</td>
          <td><span class="status-chip ${chipClass}">${escapeHtml(r.status)}</span></td>
          <td>${renderFileCell(r.word)}</td>
          <td>${renderFileCell(r.slide)}</td>
        </tr>
      `;
    }).join('');

    // Wire file actions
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

  async function handleAdminFileDownload(id, name) {
    try {
      // get signed url then open
      const data = await api(`/api/admin/submissions/${encodeURIComponent(id)}/download`);
      // Open in new tab (signed URL)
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
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function downloadSubjectZip() {
    if (!state.selectedSubjectId) return;
    try {
      downloadSubjectZipBtn.disabled = true;
      downloadSubjectZipBtn.textContent = 'Hazırlanır...';
      await downloadProtectedFile(`/api/admin/subjects/${encodeURIComponent(state.selectedSubjectId)}/download-zip`, 'fenn.zip');
      showToast('ZIP yüklənir.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      downloadSubjectZipBtn.disabled = false;
      downloadSubjectZipBtn.textContent = 'Fənni ZIP yüklə';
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
    studentsTableBody.innerHTML = '<tr><td colspan="6" class="table-empty">Yüklənir...</td></tr>';
    try {
      const data = await api('/api/admin/students');
      const students = data.students || [];
      renderStudents(students);
    } catch (err) {
      studentsTableBody.innerHTML = `<tr><td colspan="6" class="table-empty">${escapeHtml(err.message)}</td></tr>`;
    }
  }

  function renderStudents(students) {
    const starredCount = students.filter((s) => s.is_starred).length;
    studentCountNote.textContent = `${students.length} tələbə · ${starredCount} ulduzlu (qorunur)`;
    if (!students.length) {
      studentsTableBody.innerHTML = '<tr><td colspan="6" class="table-empty">Hələ tələbə əlavə edilməyib.</td></tr>';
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
    const id = btn.getAttribute('data-student-star');
    const nextStarred = btn.getAttribute('data-starred') !== '1';
    try {
      await api(`/api/admin/students/${encodeURIComponent(id)}/star`, {
        method: 'PATCH',
        body: JSON.stringify({ starred: nextStarred }),
      });
      showToast(nextStarred ? 'Tələbə ulduzlandı (qorunur).' : 'Ulduz silindi.', 'success');
      await loadStudents();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function addStudent(e) {
    e.preventDefault();
    const firstName = document.getElementById('stuFirstName').value.trim();
    const lastName = document.getElementById('stuLastName').value.trim();
    const fin = document.getElementById('stuFin').value.trim();
    if (!firstName || !lastName || !fin) {
      showToast('Ad, soyad və FİN kodu doldurun.', 'error');
      return;
    }
    try {
      await api('/api/admin/students', {
        method: 'POST',
        body: JSON.stringify({ firstName, lastName, fin, starred: document.getElementById('stuStarred').checked }),
      });
      addStudentForm.reset();
      showToast('Tələbə əlavə edildi.', 'success');
      await loadStudents();
      await loadStats();
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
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
        await loadStats();
        if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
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
      await loadStats();
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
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
      await loadStats();
      if (state.selectedSubjectId) await loadReport(state.selectedSubjectId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ---------- Wiring ----------
  function bindEvents() {
    document.getElementById('year').textContent = String(new Date().getFullYear());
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
    deleteSubjectFilesBtn.addEventListener('click', deleteSubjectFiles);
    downloadAllZipBtn.addEventListener('click', downloadAllZip);
    deleteAllFilesBtn.addEventListener('click', deleteAllFiles);

    addStudentForm.addEventListener('submit', addStudent);
    bulkStudentForm.addEventListener('submit', bulkAddStudents);
    deleteUnstarredBtn.addEventListener('click', deleteUnstarredStudents);
  }

  async function refreshAll() {
    await Promise.all([loadStats(), loadSubjects(), loadStudents()]);
    // If a subject was selected, refresh its report too
    if (state.selectedSubjectId) {
      const stillExists = state.subjects.some((s) => s.id === state.selectedSubjectId);
      if (stillExists) await loadReport(state.selectedSubjectId);
      else { state.selectedSubjectId = null; clearReport(); }
    }
  }

  async function init() {
    bindEvents();
    if (isAuthed()) {
      // Verify password still valid
      try {
        await api('/api/admin/stats');
        showDashboard(true);
        await refreshAll();
      } catch (err) {
        // Invalid/expired session password
        setAdminPassword('');
        showDashboard(false);
      }
    } else {
      showDashboard(false);
    }
  }

  init();
})();
