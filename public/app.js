/**
 * Student-facing logic
 * - Login with firstName/lastName/FIN
 * - List subjects
 * - Upload/replace/delete own Word & Slide per subject
 */
(() => {
  'use strict';

  // ---------- State ----------
  const state = {
    student: loadStudent(),
    subjects: [],
    currentSubject: null,
    currentSubmissions: [], // for current subject
    topicData: null,
    selectedTopicId: null,
    activeStudentTab: 'topics',
  };

  // ---------- Elements ----------
  const loginSection = document.getElementById('loginSection');
  const appSection = document.getElementById('appSection');
  const loginForm = document.getElementById('loginForm');
  const loginError = document.getElementById('loginError');
  const loginBtn = document.getElementById('loginBtn');
  const userBadge = document.getElementById('userBadge');
  const userBadgeName = document.getElementById('userBadgeName');
  const logoutBtn = document.getElementById('logoutBtn');
  const subjectsGrid = document.getElementById('subjectsGrid');
  const subjectsEmpty = document.getElementById('subjectsEmpty');
  const refreshSubjectsBtn = document.getElementById('refreshSubjectsBtn');

  // Modal
  const subjectModal = document.getElementById('subjectModal');
  const modalBackdrop = document.getElementById('modalBackdrop');
  const modalClose = document.getElementById('modalClose');
  const modalTitle = document.getElementById('modalTitle');
  const modalSubtitle = document.getElementById('modalSubtitle');
  const modalNotice = document.getElementById('modalNotice');
  const modalTopicsPane = document.getElementById('modalTopicsPane');
  const modalUploadPane = document.getElementById('modalUploadPane');
  const panelTitle = document.getElementById('panelTitle');
  const panelDesc = document.getElementById('panelDesc');
  const wordInput = document.getElementById('wordInput');
  const slideInput = document.getElementById('slideInput');
  const wordStatus = document.getElementById('wordStatus');
  const slideStatus = document.getElementById('slideStatus');
  const wordDeleteBtn = document.getElementById('wordDeleteBtn');
  const slideDeleteBtn = document.getElementById('slideDeleteBtn');
  const wordBtnText = document.getElementById('wordBtnText');
  const slideBtnText = document.getElementById('slideBtnText');
  const wordProgress = document.getElementById('wordProgress');
  const slideProgress = document.getElementById('slideProgress');

  // Referat topics
  const topicSection = document.getElementById('topicSection');
  const topicChosenBox = document.getElementById('topicChosenBox');
  const topicList = document.getElementById('topicList');
  const topicError = document.getElementById('topicError');
  const topicConfirmWrap = document.getElementById('topicConfirmWrap');
  const topicConfirmBtn = document.getElementById('topicConfirmBtn');
  const topicRefreshBtn = document.getElementById('topicRefreshBtn');

  // ---------- Utils ----------
  function loadStudent() {
    try {
      const raw = localStorage.getItem('student');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      // Köhnə formatda token yoxdursa, yenidən giriş tələb olunur.
      if (!parsed || !parsed.id || !parsed.token) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function saveStudent(student) {
    state.student = student;
    localStorage.setItem('student', JSON.stringify(student));
  }

  function clearStudent() {
    state.student = null;
    localStorage.removeItem('student');
  }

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
    }, 2800);
  }

  function setLoginError(msg) {
    if (!msg) {
      loginError.classList.add('hidden');
      loginError.textContent = '';
      return;
    }
    loginError.textContent = msg;
    loginError.classList.remove('hidden');
  }

  function showModalNotice(msg, kind = 'info') {
    if (!msg) {
      modalNotice.className = 'alert hidden';
      modalNotice.textContent = '';
      return;
    }
    modalNotice.className = `alert alert-${kind === 'error' ? 'error' : kind === 'success' ? 'success' : 'info'}`;
    modalNotice.textContent = msg;
  }

  async function api(path, options = {}) {
    const headers = Object.assign({ 'Accept': 'application/json' }, options.headers || {});
    if (state.student && state.student.token) {
      headers['x-student-token'] = state.student.token;
    }
    // Don't set Content-Type for FormData (browser sets boundary)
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

  // ---------- Auth / UI state ----------
  function syncAuthUI() {
    const loggedIn = !!(state.student && state.student.id);
    loginSection.classList.toggle('hidden', loggedIn);
    appSection.classList.toggle('hidden', !loggedIn);
    userBadge.classList.toggle('hidden', !loggedIn);
    if (loggedIn) {
      userBadgeName.textContent = `${state.student.firstName} ${state.student.lastName}`;
    } else {
      userBadgeName.textContent = '';
    }
  }

  async function handleLogin(e) {
    e.preventDefault();
    setLoginError('');
    const firstName = document.getElementById('firstName').value.trim();
    const lastName = document.getElementById('lastName').value.trim();
    const fin = document.getElementById('finCode').value.trim();

    if (!firstName || !lastName || !fin) {
      setLoginError('Zəhmət olmasa ad, soyad və FİN kodu daxil edin.');
      return;
    }

    loginBtn.disabled = true;
    loginBtn.querySelector('.btn-text').textContent = 'Yoxlanılır...';
    try {
      const data = await api('/api/student/login', {
        method: 'POST',
        body: JSON.stringify({ firstName, lastName, fin }),
      });
      saveStudent({ ...data.student, token: data.token });
      syncAuthUI();
      await loadSubjects();
      showToast('Uğurla daxil oldunuz.', 'success');
    } catch (err) {
      setLoginError(err.message || 'Giriş zamanı xəta baş verdi.');
    } finally {
      loginBtn.disabled = false;
      loginBtn.querySelector('.btn-text').textContent = 'Daxil ol';
    }
  }

  function handleLogout() {
    clearStudent();
    closeModal();
    syncAuthUI();
    setLoginError('');
    loginForm.reset();
  }

  // ---------- Subjects ----------
  async function loadSubjects() {
    subjectsGrid.innerHTML = '<div class="muted-note" style="padding:8px 0;">Fənnlər yüklənir...</div>';
    subjectsEmpty.classList.add('hidden');
    try {
      const data = await api('/api/subjects');
      state.subjects = data.subjects || [];
      renderSubjects();
    } catch (err) {
      subjectsGrid.innerHTML = '';
      subjectsEmpty.classList.remove('hidden');
      subjectsEmpty.innerHTML = `
        <div class="empty-icon">⚠️</div>
        <h3>Fənnlər yüklənmədi</h3>
        <p>${escapeHtml(err.message)}</p>
      `;
    }
  }

  function renderSubjects() {
    if (!state.subjects.length) {
      subjectsGrid.innerHTML = '';
      subjectsEmpty.classList.remove('hidden');
      subjectsEmpty.innerHTML = `
        <div class="empty-icon">📁</div>
        <h3>Hələ fənn əlavə edilməyib</h3>
        <p>Admin paneldən fənn əlavə edildikdən sonra burada görünəcək.</p>
      `;
      return;
    }

    subjectsEmpty.classList.add('hidden');
    subjectsGrid.innerHTML = state.subjects.map((s) => `
      <button class="subject-card" type="button" data-subject-id="${escapeHtml(s.id)}" data-subject-name="${escapeHtml(s.name)}">
        <div class="subject-card-top">
          <div class="folder-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
              <path d="M3 7.5C3 6.67157 3.67157 6 4.5 6H9L10.5 8H19.5C20.3284 8 21 8.67157 21 9.5V17.5C21 18.3284 20.3284 19 19.5 19H4.5C3.67157 19 3 18.3284 3 17.5V7.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
            </svg>
          </div>
          <span class="subject-card-arrow" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M9 6L15 12L9 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
          </span>
        </div>
        <h3 class="subject-name">${escapeHtml(s.name)}</h3>
        <div class="subject-meta">
          <span>${Number(s.file_count || 0)} sənəd</span>
          <span class="subject-meta-dot"></span>
          <span>Yükləmək üçün açın</span>
        </div>
      </button>
    `).join('');

    subjectsGrid.querySelectorAll('[data-subject-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openSubjectModal(btn.getAttribute('data-subject-id'), btn.getAttribute('data-subject-name'));
      });
    });
  }

  // ---------- Modal / submissions ----------
  function openSubjectModal(subjectId, subjectName) {
    state.currentSubject = state.subjects.find((x) => x.id === subjectId) || { id: subjectId, name: subjectName };
    modalTitle.textContent = subjectName;
    showModalNotice('');
    resetUploadUI();
    subjectModal.classList.remove('hidden');
    subjectModal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    syncDeadlineUI();
    resetTopicUI();
    setStudentTab(state.activeStudentTab);
    loadMySubmissions();
    loadTopics();
  }

  function closeModal() {
    subjectModal.classList.add('hidden');
    subjectModal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    state.currentSubject = null;
    state.currentSubmissions = [];
    state.topicData = null;
    state.selectedTopicId = null;
    resetUploadUI();
    resetTopicUI();
    // clear file inputs
    wordInput.value = '';
    slideInput.value = '';
  }

  function setStudentTab(tab) {
    const active = tab === 'upload' ? 'upload' : 'topics';
    state.activeStudentTab = active;
    document.querySelectorAll('[data-student-tab]').forEach((btn) => {
      const isActive = btn.getAttribute('data-student-tab') === active;
      btn.classList.toggle('active', isActive);
      if (btn.getAttribute('role') === 'tab') btn.setAttribute('aria-selected', String(isActive));
    });
    modalTopicsPane.classList.toggle('hidden', active !== 'topics');
    modalUploadPane.classList.toggle('hidden', active !== 'upload');
    modalSubtitle.textContent = active === 'topics'
      ? 'Bu fənn üçün referat mövzunuzu seçin.'
      : 'Word və Slayd fayllarınızı yükləyin.';
    panelTitle.textContent = active === 'topics'
      ? 'Fənn seçib referat mövzunuzu ayırın'
      : 'Fənn seçib fayllarınızı yükləyin';
    panelDesc.textContent = active === 'topics'
      ? 'Bu fənndə yalnız 1 boş mövzu seçə bilərsiniz. Mövzu seçdikdən sonra fayllarınızı yükləyə bilərsiniz.'
      : 'Hər fənn üçün 1 Word və 1 Slayd (PPT/PDF) yükləyə bilərsiniz. Yüklədiyiniz faylı istədiyiniz vaxt dəyişə və ya silə bilərsiniz.';
  }

  function resetUploadUI() {
    setFileStatus('word', null);
    setFileStatus('slide', null);
    setProgress('word', false);
    setProgress('slide', false);
  }

  function resetTopicUI() {
    topicChosenBox.classList.add('hidden');
    topicChosenBox.innerHTML = '';
    topicList.innerHTML = '<div class="topic-empty">Yüklənir...</div>';
    topicError.classList.add('hidden');
    topicError.textContent = '';
    topicConfirmWrap.classList.add('hidden');
    topicConfirmBtn.disabled = true;
  }

  function showTopicError(msg) {
    if (!msg) {
      topicError.classList.add('hidden');
      topicError.textContent = '';
      return;
    }
    topicError.textContent = msg;
    topicError.classList.remove('hidden');
  }

  async function loadTopics() {
    if (!state.currentSubject) return;
    try {
      const data = await api(`/api/topics?subjectId=${encodeURIComponent(state.currentSubject.id)}`);
      state.topicData = data;
      state.selectedTopicId = data.myTopic ? String(data.myTopic.id) : null;
      renderTopics();
    } catch (err) {
      if (err.status === 401) {
        showTopicError('Mövzu seçmək üçün yenidən daxil olun.');
      } else {
        showTopicError(err.message);
      }
    }
  }

  function renderTopics() {
    const data = state.topicData;
    topicChosenBox.classList.add('hidden');
    topicChosenBox.innerHTML = '';
    topicConfirmWrap.classList.add('hidden');
    topicConfirmBtn.disabled = true;
    if (!data || !data.topics || !data.topics.length) {
      topicList.innerHTML = '<div class="topic-empty">Bu fənn üçün hələ referat mövzusu əlavə edilməyib.</div>';
      return;
    }
    showTopicError('');

    if (data.myTopic) {
      topicChosenBox.innerHTML = `
        <div>
          <strong>Sizin seçdiyiniz referat: #${Number(data.myTopic.topic_number)} - ${escapeHtml(data.myTopic.topic_title)}</strong>
          <span class="topic-chosen-date">${formatDate(data.myTopic.selected_at)}</span>
        </div>
        <button id="topicResetBtn" class="btn btn-ghost btn-small" type="button">Seçimi dəyiş</button>
      `;
      topicChosenBox.classList.remove('hidden');
      const resetBtn = document.getElementById('topicResetBtn');
      if (resetBtn) resetBtn.addEventListener('click', resetTopicSelection);
    } else {
      topicChosenBox.classList.add('hidden');
      topicConfirmWrap.classList.remove('hidden');
      topicConfirmBtn.disabled = !state.selectedTopicId;
      topicConfirmBtn.textContent = state.selectedTopicId ? 'Seçimi təsdiqlə' : 'Mövzu seçin';
    }

    topicList.innerHTML = data.topics.map((t) => {
      const isMine = !!t.mine;
      const disabled = t.selected || !!data.myTopic;
      const active = state.selectedTopicId === String(t.id);
      const cls = [
        'topic-row',
        isMine ? 'is-mine' : '',
        t.selected && !isMine ? 'is-taken' : '',
        active ? 'is-active' : '',
      ].filter(Boolean).join(' ');
      const status = isMine
        ? '<span class="badge good">Sizin seçiminiz</span>'
        : t.selected
          ? '<span class="badge bad">Tutulub</span>'
          : '<span class="badge">Boşdur</span>';
      return `
        <button class="${cls}" type="button" data-topic-id="${escapeHtml(t.id)}" ${disabled ? 'disabled' : ''}>
          <span class="topic-num">#${Number(t.topic_number)}</span>
          <span class="topic-title">${escapeHtml(t.topic_title)}</span>
          ${status}
        </button>
      `;
    }).join('');

    topicList.querySelectorAll('[data-topic-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        state.selectedTopicId = btn.getAttribute('data-topic-id');
        renderTopics();
      });
    });
  }

  async function confirmTopicSelection() {
    if (!state.currentSubject || !state.selectedTopicId || state.topicData?.myTopic) return;
    showTopicError('');
    topicConfirmBtn.disabled = true;
    topicConfirmBtn.textContent = 'Təsdiqlənir...';
    try {
      await api('/api/topics/select', {
        method: 'POST',
        body: JSON.stringify({ topicId: state.selectedTopicId, subjectId: state.currentSubject.id }),
      });
      showToast('Referat mövzunuz təsdiqləndi.', 'success');
      await loadTopics();
    } catch (err) {
      await loadTopics();
      showTopicError(err.message);
      showToast(err.message, 'error');
    } finally {
      topicConfirmBtn.textContent = 'Seçimi təsdiqlə';
    }
  }

  async function resetTopicSelection() {
    if (!state.currentSubject || !state.topicData?.myTopic) return;
    if (!confirm('Seçdiyiniz mövzunu ləğv etmək istədiyinizə əminsiniz? Sonra başqa mövzu seçə biləcəksiniz.')) return;
    showTopicError('');
    try {
      await api('/api/topics/reset', {
        method: 'POST',
        body: JSON.stringify({ subjectId: state.currentSubject.id }),
      });
      showToast('Mövzu seçimi ləğv olundu. İndi başqa mövzu seçə bilərsiniz.', 'success');
      await loadTopics();
    } catch (err) {
      showTopicError(err.message);
      showToast(err.message, 'error');
    }
  }

  function setProgress(type, on) {
    const el = type === 'word' ? wordProgress : slideProgress;
    el.classList.toggle('hidden', !on);
  }

  function setFileStatus(type, submission) {
    const statusEl = type === 'word' ? wordStatus : slideStatus;
    const deleteBtn = type === 'word' ? wordDeleteBtn : slideDeleteBtn;
    const btnText = type === 'word' ? wordBtnText : slideBtnText;

    if (!submission) {
      statusEl.innerHTML = '<span class="status-pill status-empty">Yüklənməyib</span>';
      deleteBtn.classList.add('hidden');
      deleteBtn.dataset.id = '';
      btnText.textContent = type === 'word' ? 'Word yüklə' : 'Slayd yüklə';
      return;
    }

    statusEl.innerHTML = `
      <span class="status-pill status-ok">Yüklənib</span>
      <div class="file-name">${escapeHtml(submission.original_name)}</div>
      <div class="file-meta">${formatBytes(submission.file_size)} · ${formatDate(submission.updated_at || submission.created_at)}</div>
    `;
    deleteBtn.classList.remove('hidden');
    deleteBtn.dataset.id = submission.id;
    btnText.textContent = type === 'word' ? 'Word-u dəyiş' : 'Slaydı dəyiş';
  }

  async function loadMySubmissions() {
    if (!state.currentSubject) return;
    wordStatus.innerHTML = '<span class="status-pill status-loading">Yüklənir...</span>';
    slideStatus.innerHTML = '<span class="status-pill status-loading">Yüklənir...</span>';
    try {
      const data = await api(`/api/my/submissions?subjectId=${encodeURIComponent(state.currentSubject.id)}`);
      state.currentSubmissions = data.submissions || [];
      const word = state.currentSubmissions.find((s) => s.file_type === 'word') || null;
      const slide = state.currentSubmissions.find((s) => s.file_type === 'slide') || null;
      setFileStatus('word', word);
      setFileStatus('slide', slide);
    } catch (err) {
      setFileStatus('word', null);
      setFileStatus('slide', null);
      showModalNotice(err.message, 'error');
    }
  }

  function validateFile(type, file) {
    const name = file.name || '';
    const ext = (name.includes('.') ? '.' + name.split('.').pop() : '').toLowerCase();
    const subj = state.currentSubject || {};
    const raw = type === 'word' ? (subj.allowed_word_ext || '.doc,.docx,.pdf') : (subj.allowed_slide_ext || '.ppt,.pptx,.pdf');
    const allowed = String(raw).split(',').map((x) => (x.trim().startsWith('.') ? x.trim() : '.' + x.trim()).toLowerCase()).filter(Boolean);
    if (!allowed.includes(ext)) {
      return (type === 'word' ? 'Word sahəsinə' : 'Slayd üçün') + ' yalnız ' + allowed.join(', ') + ' formatında fayl yükləyə bilərsiniz.';
    }
    return null;
  }

  function isLockedSubject() {
    return !!state.currentSubject?.is_locked || (state.currentSubject?.deadline_at && Date.parse(state.currentSubject.deadline_at) < Date.now());
  }

  function syncDeadlineUI() {
    const locked = isLockedSubject();
    wordInput.disabled = locked;
    slideInput.disabled = locked;
    wordDeleteBtn.disabled = locked;
    slideDeleteBtn.disabled = locked;
    wordBtnText.textContent = locked ? 'Yükləmə bağlıdır' : 'Word yüklə';
    slideBtnText.textContent = locked ? 'Yükləmə bağlıdır' : 'Slayd yüklə';
    if (locked) {
      const until = state.currentSubject?.deadline_at ? ' (' + formatDate(state.currentSubject.deadline_at) + ')' : '';
      showModalNotice('Bu fənn üçün yükləmə müddəti bitib' + until + '.', 'error');
    } else if (state.currentSubject?.deadline_at) {
      showModalNotice('Son yükləmə tarixi: ' + formatDate(state.currentSubject.deadline_at), 'info');
    }
    const extFor = (type) => {
      const raw = type === 'word' ? (state.currentSubject?.allowed_word_ext || '.doc,.docx,.pdf') : (state.currentSubject?.allowed_slide_ext || '.ppt,.pptx,.pdf');
      return String(raw).split(',').map((x) => x.trim().startsWith('.') ? x.trim() : '.' + x.trim()).join(',');
    };
    wordInput.accept = extFor('word');
    slideInput.accept = extFor('slide');
  }

  async function uploadFile(type, file) {
    if (!state.currentSubject || isLockedSubject()) return;
    const errMsg = validateFile(type, file);
    if (errMsg) {
      showModalNotice(errMsg, 'error');
      return;
    }

    showModalNotice('');
    setProgress(type, true);
    const input = type === 'word' ? wordInput : slideInput;
    input.disabled = true;

    const form = new FormData();
    form.append('subjectId', state.currentSubject.id);
    form.append('fileType', type);
    form.append('file', file);

    try {
      const data = await api('/api/submissions', { method: 'POST', body: form });
      const msg = data.replaced ? 'Fayl yeniləndi.' : 'Fayl yükləndi.';
      showToast(msg, 'success');
      showModalNotice(msg, 'success');
      await loadMySubmissions();
      loadSubjects();
    } catch (err) {
      showModalNotice(err.message, 'error');
      showToast(err.message, 'error');
    } finally {
      setProgress(type, false);
      input.disabled = isLockedSubject();
      input.value = '';
    }
  }

  async function deleteFile(type) {
    if (isLockedSubject()) return;
    const btn = type === 'word' ? wordDeleteBtn : slideDeleteBtn;
    const id = btn.dataset.id;
    if (!id) return;
    if (!confirm('Bu faylı silmək istədiyinizə əminsiniz?')) return;

    try {
      await api(`/api/submissions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('Fayl silindi.', 'success');
      showModalNotice('Fayl silindi.', 'success');
      await loadMySubmissions();
      loadSubjects();
    } catch (err) {
      showModalNotice(err.message, 'error');
      showToast(err.message, 'error');
    }
  }

  // ---------- Events ----------
  function bindEvents() {
    document.getElementById('year').textContent = String(new Date().getFullYear());

    loginForm.addEventListener('submit', handleLogin);
    logoutBtn.addEventListener('click', handleLogout);
    refreshSubjectsBtn.addEventListener('click', loadSubjects);

    modalBackdrop.addEventListener('click', closeModal);
    modalClose.addEventListener('click', closeModal);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !subjectModal.classList.contains('hidden')) closeModal();
    });

    wordInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) uploadFile('word', file);
    });
    slideInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) uploadFile('slide', file);
    });

    wordDeleteBtn.addEventListener('click', () => deleteFile('word'));
    slideDeleteBtn.addEventListener('click', () => deleteFile('slide'));

    topicRefreshBtn.addEventListener('click', loadTopics);
    topicConfirmBtn.addEventListener('click', confirmTopicSelection);
    document.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('[data-student-tab]');
      if (tabBtn) setStudentTab(tabBtn.getAttribute('data-student-tab'));
    });
  }

  // ---------- Init ----------
  async function init() {
    bindEvents();
    syncAuthUI();
    if (state.student && state.student.id) {
      await loadSubjects();
    }
  }

  init();
})();
